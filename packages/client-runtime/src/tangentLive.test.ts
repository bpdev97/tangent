import { EnvironmentId, ThreadId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { type TangentLiveInput } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  publishVoiceHistory,
  watchVoiceHistory,
  savedVoiceNotes,
  type VoiceHistory,
} from "./tangentVoiceHistory.ts";
import { deriveThreadFeedPresentation, type ThreadFeedEntry } from "./work-log/threadFeed.ts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  draftLive,
  LiveSession,
  withVoicePreview,
  type LiveCall,
  type LiveTransport,
} from "./tangentLive.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
const subscriptions = new Set<() => void>();
afterEach(() => {
  for (const dispose of subscriptions) dispose();
  subscriptions.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const scope = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("chat") };
async function setup(send?: LiveCall, draft = false) {
  const actions: Array<TangentLiveInput["action"]> = [];
  const events: string[] = [];
  const phases: string[] = [];
  const history: string[][] = [];
  let closed = false;
  let receive: (v: string) => void = () => {};
  const session = new LiveSession(
    "mobile",
    async (action, signal) => {
      actions.push(action);
      if (action.kind === "connect") return { kind: "connected" };
      if (send) return send(action, signal);
      if (action.kind === "send") return { kind: "sent", runId: RunId.make("run1") };
      return { kind: "reply", text: "Done" };
    },
    (phase) => phases.push(phase),
  );
  const subscription = watchVoiceHistory(
    scope,
    async () => AsyncResult.success({ kind: "blocked" as const }),
    ({ notes }) => history.push(notes.map((n) => n.text)),
  );
  subscriptions.add(subscription.dispose);
  const transport: LiveTransport = {
    start: async () => {},
    clear: () => events.push("clear"),
    send: (data) => events.push(data),
    close: () => {
      closed = true;
    },
  };
  await session.start(
    (handler) => {
      receive = handler;
      return transport;
    },
    { draft, scope },
  );
  const emit = (e: unknown) => receive(JSON.stringify(e));
  return {
    actions,
    events,
    history,
    phases,
    emit,
    session,
    closed: () => closed,
  };
}
it("keeps saved speech scoped and ignores stale reads after a save, refresh or exit", async () => {
  const delayed = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const show = vi.fn<(state: VoiceHistory) => void>();
  const history = watchVoiceHistory(
    scope,
    async (request, { signal }) => {
      expect(request).toEqual({
        environmentId: scope.environmentId,
        input: { threadId: scope.threadId, action: { kind: "notes" } },
      });
      signals.push(signal);
      await delayed.promise;
      return AsyncResult.success({ kind: "notes" as const, notes: [] });
    },
    show,
  );
  const other = { ...scope, environmentId: EnvironmentId.make("other") };
  publishVoiceHistory(other, []);
  publishVoiceHistory({ ...scope, threadId: ThreadId.make("other") }, []);
  expect(signals[0]?.aborted).toBe(false);
  history.refresh();
  expect(signals[0]?.aborted).toBe(true);
  const notes = [{ id: "a", text: "Saved", updatedAt: "now" }];
  publishVoiceHistory(scope, notes);
  expect(signals[1]?.aborted).toBe(true);
  expect(savedVoiceNotes(show.mock.calls[0]?.[0], other)).toBeUndefined();
  history.refresh();
  history.dispose();
  expect(signals[2]?.aborted).toBe(true);
  publishVoiceHistory(scope, []);
  delayed.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(show).toHaveBeenCalledExactlyOnceWith({ ...scope, notes });
});

it("keeps a spoken status before a written answer and the spoken explanation after it", async () => {
  vi.setSystemTime("2026-12-18T20:00:00.000Z");
  const result = Promise.withResolvers<{ kind: "reply"; text: string }>();
  const v = await setup(
    async (a) => (a.kind === "wait" ? result.promise : { kind: "notes", notes: [] }),
    true,
  );
  v.emit({ type: "session.updated" });
  v.session.observeThread(typedTurn(1, "Can you plot it?"));
  const words = (text: string, start: number, end: number) =>
    v.emit({ type: "live.words", role: "assistant", text, start, end });
  words("I’m still pulling the numbers.", 0, 500);
  await vi.advanceTimersByTimeAsync(200);
  const writtenAt = "2026-12-18T20:00:00.200Z";
  result.resolve({ kind: "reply", text: "Here is the chart." });
  await vi.advanceTimersByTimeAsync(100);
  words("Yes, it’s plotted above.", 600, 1000);
  words(" by Tuesday.", 1500, 1900);
  words(" The line falls", 1000, 1500);
  await vi.advanceTimersByTimeAsync(100);
  expect(LiveSession.previewFor(scope)?.map((line) => line.text)).toEqual([
    "Yes, it’s plotted above. The line falls by Tuesday.",
  ]);
  await vi.advanceTimersByTimeAsync(2000);
  const lines = v.actions.filter((a) => a.kind === "transcript");
  expect(lines.map((a) => a.text)).toEqual([
    "I’m still pulling the numbers.",
    "Yes, it’s plotted above. The line falls by Tuesday.",
  ]);
  expect(lines[0]!.createdAt < writtenAt && writtenAt < lines[1]!.createdAt).toBe(true);
  v.session.stop();
});

it("ends the previous call and times out an unanswered setup", async () => {
  const v = await setup();
  const next = await setup();
  expect(v.closed()).toBe(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(next.closed()).toBe(true);
});
it("creates a draft once on the first content even if a task races the transcript", async () => {
  const create = vi.fn(async () => {});
  const request: LiveCall = async () => ({ kind: "connected" });
  const call = draftLive(request, create);
  const signal = new AbortController().signal;
  await call({ kind: "connect" }, signal);
  await call({ kind: "notes" }, signal);
  expect(create).not.toHaveBeenCalled();
  await Promise.all([
    call(
      {
        kind: "transcript",
        role: "user",
        id: "live_u_a",
        text: "First question",
        createdAt: "now",
      },
      signal,
    ),
    call({ kind: "send", id: "live_u_a", client: "web", text: "Lookup" }, signal),
  ]);
  expect(create).toHaveBeenCalledExactlyOnceWith("First question");
});
function typedTurn(ordinal: number, text: string, id = "m" + ordinal) {
  const userMessageId = MessageId.make(id);
  return {
    runs: [{ id: RunId.make("r" + ordinal), ordinal, userMessageId }],
    messages: [
      {
        id: userMessageId,
        role: "user" as const,
        createdBy: "user" as const,
        creationSource: "web" as const,
        text,
      },
    ],
  };
}
it("matches an OpenAI client delegation to the spoken request exactly once, and saves both sides", async () => {
  const v = await setup(
    async (a) =>
      a.kind === "send"
        ? { kind: "sent", runId: RunId.make("one") }
        : a.kind === "wait"
          ? { kind: "reply", text: "Violet" }
          : { kind: "notes", notes: [] },
    true,
  );
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", start: 100, end: 300, text: "Check the" });
  v.emit({ type: "live.delegate", id: "call1", offset: 800 });
  v.emit({ type: "live.words", role: "user", start: 400, end: 800, text: " logo color." });
  v.emit({ type: "live.delegate", id: "call1", offset: 800 });
  v.emit({ type: "live.delegate", id: "call2", offset: 800 });
  await vi.advanceTimersByTimeAsync(600);
  expect(v.actions.filter((a) => a.kind === "send")).toEqual([
    expect.objectContaining({ text: "Check the logo color." }),
  ]);
  expect(v.events.map((e) => JSON.parse(e))).toEqual([
    expect.objectContaining({ task: "call1", speak: false }),
    expect.objectContaining({
      task: "call1",
      speak: true,
      text: expect.stringContaining("Violet"),
    }),
  ]);
  v.emit({ type: "live.words", role: "assistant", start: 1500, end: 1900, text: "It is violet." });
  v.emit({ type: "response.output_audio.delta", delta: "AAA=" });
  v.session.finish();
  v.emit({ type: "live.delegate", id: "call3", offset: 1900 });
  await vi.advanceTimersByTimeAsync(2500);
  expect(v.events).not.toContain("audio:AAA=");
  expect(v.actions.filter((a) => a.kind === "transcript").map((a) => a.text)).toEqual([
    "Check the logo color.",
    "It is violet.",
  ]);
  expect(v.closed()).toBe(true);
});
it("keeps an exact GPT readback in the thread once and preserves a later repetition", async () => {
  const v = await setup(
    async (a) =>
      a.kind === "wait" ? { kind: "reply", text: "Sunny." } : { kind: "notes", notes: [] },
    true,
  );
  v.emit({ type: "session.updated" });
  v.session.observeThread(typedTurn(1, "Weather?"));
  await vi.advanceTimersByTimeAsync(100);
  const answer = { type: "live.words", role: "assistant", start: 300, end: 900, text: "Sunny." };
  v.emit(answer);
  await vi.advanceTimersByTimeAsync(2100);
  expect(v.actions.map((a) => a.kind)).toEqual(["connect", "wait"]);
  v.emit({ ...answer, start: 3100, end: 3700 });
  await vi.advanceTimersByTimeAsync(2100);
  expect(v.actions.map((a) => a.kind)).toEqual(["connect", "wait", "transcript"]);
  v.session.stop();
});
it("doesn't turn conversation, stale delegations or transcript fragments after End into work", async () => {
  const v = await setup(async () => ({ kind: "notes", notes: [] }), false);
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", start: 0, end: 200, text: "I like this." });
  v.emit({ type: "live.delegate", id: "late", offset: 10200 });
  await vi.advanceTimersByTimeAsync(2100);
  v.session.finish();
  v.emit({ type: "live.words", role: "user", start: 11000, end: 11300, text: "Goodbye." });
  await vi.advanceTimersByTimeAsync(3000);
  expect(v.actions.map((a) => a.kind)).toEqual(["connect", "transcript", "transcript"]);
});
it("streams both speakers locally, replacing each partial with its own saved line", async () => {
  const notes: { id: string; text: string; updatedAt: string }[] = [];
  const v = await setup(async (a) => {
    if (a.kind === "transcript") notes.push({ id: a.id, text: a.text, updatedAt: a.createdAt });
    return { kind: "notes", notes: [...notes] };
  }, false);
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", text: "Which", start: 0, end: 500 });
  await vi.advanceTimersByTimeAsync(100);
  const first = LiveSession.previewFor(scope)?.[0];
  expect(first).toMatchObject({ role: "user", text: "Which" });
  expect(
    LiveSession.previewFor({ ...scope, environmentId: EnvironmentId.make("other") }),
  ).toBeUndefined();
  expect(LiveSession.previewFor({ ...scope, threadId: ThreadId.make("other") })).toBeUndefined();
  expect(notes).toHaveLength(0);
  v.emit({ type: "live.words", role: "user", text: " one?", start: 500, end: 800 });
  await vi.advanceTimersByTimeAsync(100);
  expect(LiveSession.previewFor(scope)).toMatchObject([{ id: first?.id, text: "Which one?" }]);
  await vi.advanceTimersByTimeAsync(1900);
  expect(notes).toHaveLength(1);
  expect(v.history).toEqual([["Which one?"]]);
  v.emit({ type: "live.words", role: "assistant", text: "The", start: 1000, end: 1200 });
  await vi.advanceTimersByTimeAsync(100);
  expect(withVoicePreview(notes, LiveSession.previewFor(scope))?.map((n) => n.text)).toEqual([
    "Which one?",
    "The",
  ]);
  v.emit({ type: "live.words", role: "assistant", text: " second.", start: 1200, end: 1480 });
  await vi.advanceTimersByTimeAsync(1900);
  expect(v.history.at(-1)).toEqual(["Which one?", "The second."]);
  expect(LiveSession.previewFor(scope)).toEqual([]);
  v.emit({ type: "live.words", role: "user", text: "Thanks!", start: 4100, end: 4600 });
  await vi.advanceTimersByTimeAsync(2000);
  v.session.stop();
  expect(LiveSession.previewFor(scope)).toBeUndefined();
  expect(v.history.at(-1)?.at(-1)).toBe("Thanks!");
});
it("keeps the last word of a question when speech overlaps the first answer packet", async () => {
  const v = await setup(async () => ({ kind: "notes", notes: [] }), false);
  v.emit({ type: "session.updated" });
  const words = (role: string, text: string, start: number, end: number) =>
    v.emit({ type: "live.words", role, text, start, end });
  words("user", "Answer in one", 7000, 7400);
  words("assistant", "Green", 7400, 7600);
  await vi.advanceTimersByTimeAsync(130);
  words("user", " word", 7600, 7800);
  words("user", " .", 7800, 8000);
  words("assistant", ".", 8000, 8200);
  await vi.advanceTimersByTimeAsync(2000);
  expect(v.actions.filter((a) => a.kind === "transcript").map((a) => [a.role, a.text])).toEqual([
    ["user", "Answer in one word."],
    ["assistant", "Green."],
  ]);
  v.session.stop();
});

it("still separates a quick follow-up from the preceding answer", async () => {
  const v = await setup(async () => ({ kind: "notes", notes: [] }), false);
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", text: "Here?", start: 0, end: 400 });
  v.emit({ type: "live.words", role: "assistant", text: "Yes.", start: 400, end: 800 });
  v.emit({ type: "live.words", role: "user", text: " And here?", start: 800, end: 1400 });
  v.emit({ type: "live.words", role: "assistant", text: "No.", start: 1600, end: 1900 });
  v.session.finish();
  await vi.advanceTimersByTimeAsync(2300);
  expect(v.actions.filter((a) => a.kind === "transcript").map((a) => a.text)).toEqual([
    "Here?",
    "Yes.",
    "And here?",
    "No.",
  ]);
});

it("feeds visible progress and speaks an early finding only once before a run settles", async () => {
  let resolve = (_value: { kind: "reply"; text: string }) => {};
  const v = await setup(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
    true,
  );
  v.emit({ type: "session.updated" });
  v.session.observeThread(typedTurn(1, "Is it supported?"));
  const row = (text: string, phase: string, fields: object = {}) =>
    ({
      item: {
        id: "a",
        type: "assistant_message",
        runId: "r1",
        parentItemId: null,
        text,
        phase,
        streaming: true,
        ...fields,
      },
    }) as OrchestrationV2ProjectedTurnItem;
  for (const fields of [
    { runId: "foreign" },
    { type: "reasoning" },
    { parentItemId: "child" },
    { type: "tool_call" },
  ])
    v.session.observeProgress([row("Private. More", "partial_answer", fields)]);
  v.session.observeProgress([row("Checking the", "commentary")]);
  expect(v.events).toEqual([]);
  v.session.observeProgress([row("Checking the docs. More", "commentary")]);
  const answer = row("Yes, on Mac. Still checking.", "partial_answer", { id: "b" });
  v.session.observeProgress([answer]);
  await vi.advanceTimersByTimeAsync(2600);
  v.session.observeProgress([answer]);
  expect(v.events.map((x) => JSON.parse(x))).toEqual([
    expect.objectContaining({ speak: false, text: expect.stringContaining("Checking the docs.") }),
    expect.objectContaining({ speak: true, text: expect.stringContaining("Yes, on Mac.") }),
  ]);
  resolve({ kind: "reply", text: "Yes, on Mac." });
  await vi.advanceTimersByTimeAsync(3000);
  expect(v.events).toHaveLength(2);
  v.session.stop();
});
it("orders a voice handoff after transcript persistence and cancels it on stop", async () => {
  let resolve = () => {};
  const v = await setup(async (a) => {
    if (a.kind === "transcript")
      await new Promise<void>((r) => {
        resolve = r;
      });
    return { kind: "notes", notes: [] };
  }, false);
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", text: "Check the docs.", start: 0, end: 500 });
  v.emit({ type: "live.delegate", id: "task", offset: 500 });
  await vi.advanceTimersByTimeAsync(700);
  expect(v.actions.map((a) => a.kind)).toEqual(["connect", "transcript"]);
  v.session.stop();
  resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(v.actions.map((a) => a.kind)).toEqual(["connect", "transcript"]);
});
it("steers the Zen follow-up into ongoing work once and speaks just one final result", async () => {
  const answer = Promise.withResolvers<{ kind: "reply"; text: string }>();
  const v = await setup(async (a) => {
    if (a.kind === "send") return { kind: "sent", runId: RunId.make("active") };
    if (a.kind === "wait") return answer.promise;
    return { kind: "notes", notes: [] };
  });
  v.emit({ type: "session.updated" });
  for (const [start, text] of [
    [0, "Check Firefox extension support."],
    [4200, "Yeah, really, I'd want to be able to use it in Zen"],
  ] as const) {
    v.emit({ type: "live.words", role: "user", start, end: start + 1250, text });
    v.emit({ type: "live.delegate", id: "task" + start, offset: start + 1250 });
    v.emit({ type: "live.delegate", id: "retry" + start, offset: start + 1250 });
    await vi.advanceTimersByTimeAsync(1850);
  }
  const sent = v.actions.filter((a) => a.kind === "send");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("use it in Zen");
  expect(sent[1]).not.toHaveProperty("route");
  expect(sent[1]?.id).toBe(v.actions.filter((a) => a.kind === "transcript")[1]?.id);
  expect(v.actions.filter((a) => a.kind === "wait")).toHaveLength(1);
  answer.resolve({ kind: "reply", text: "It works in Zen." });
  await vi.advanceTimersByTimeAsync(10);
  expect(v.events.map((e) => JSON.parse(e)).filter((e) => e.speak)).toEqual([
    expect.objectContaining({
      task: "task4200",
      text: expect.stringContaining("It works in Zen."),
    }),
  ]);
  v.session.stop();
});

it("rejoins a promoted voice draft before the draft route catches up", async () => {
  const create = vi.fn(async () => {});
  const call = draftLive(
    async (action) =>
      action.kind === "connect"
        ? { kind: "connected", context: '{"recent":[]}' }
        : { kind: "notes", notes: [] },
    create,
  );
  const signal = new AbortController().signal;
  await call({ kind: "connect" }, signal);
  await call(
    { kind: "transcript", id: "live_u_1", text: "Continue.", role: "user", createdAt: "now" },
    signal,
  );
  await call(
    { kind: "transcript", id: "live_a_2", text: "Sure.", role: "assistant", createdAt: "later" },
    signal,
  );
  expect(create).not.toHaveBeenCalled();
});
it("retries a lost save receipt by ID, keeps talking and never retries a dispatch", async () => {
  let writes = 0;
  const v = await setup(async (a) => {
    if (a.kind === "transcript" && ++writes === 1) throw Error("lost receipt");
    if (a.kind === "send") throw Error("delivery uncertain");
    return { kind: "notes", notes: [] };
  });
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", text: "Find it.", start: 0, end: 500 });
  v.emit({ type: "live.delegate", offset: 500, id: "request" });
  await vi.advanceTimersByTimeAsync(1200);
  const transcripts = v.actions.filter((a) => a.kind === "transcript");
  expect(transcripts).toHaveLength(2);
  expect(transcripts[0]).toEqual(transcripts[1]);
  expect(v.actions.filter((a) => a.kind === "send")).toHaveLength(1);
  expect(v.closed()).toBe(false);
  v.session.stop();
});
it("leaves media open and saves later speech after two failed attempts", async () => {
  let failed = 0;
  const v = await setup(async () => {
    if (++failed < 3) throw Error("host unavailable");
    return { kind: "notes", notes: [] };
  });
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", text: "Hi", start: 0, end: 200 });
  await vi.advanceTimersByTimeAsync(2600);
  v.emit({ type: "live.words", role: "assistant", text: "Hello", start: 3100, end: 3400 });
  await vi.advanceTimersByTimeAsync(2600);
  expect(v.closed()).toBe(false);
  expect(failed).toEqual(3);
  expect(v.history).toEqual([[]]);
  v.session.stop();
});

it("keeps a late scanner question before its reply and sends the same punctuation to the agent", async () => {
  const v = await setup(async (a) =>
    a.kind === "send"
      ? { kind: "sent", runId: RunId.make("reviews") }
      : a.kind === "wait"
        ? { kind: "reply", text: "Reviews" }
        : { kind: "notes", notes: [] },
  );
  v.emit({ type: "session.updated" });
  v.emit({
    type: "live.words",
    role: "assistant",
    text: "I’ll check reviews.",
    start: 2400,
    end: 3100,
  });
  v.emit({
    type: "live.words",
    role: "user",
    text: "Hmm .Is it any good? Try v1.2 at example.com",
    start: 700,
    end: 2300,
  });
  v.emit({ type: "live.delegate", id: "lookup", offset: 2300 });
  await vi.advanceTimersByTimeAsync(2400);
  const transcript = v.actions.filter((a) => a.kind === "transcript");
  expect(transcript.map((a) => a.role)).toEqual(["user", "assistant"]);
  expect(transcript[0]!.createdAt < transcript[1]!.createdAt).toBe(true);
  expect(transcript[0]!.text).toBe("Hmm. Is it any good? Try v1.2 at example.com");
  expect(v.actions.find((a) => a.kind === "send")?.text).toBe(transcript[0]!.text);
  v.session.stop();
});

it("only a delegated call can receive an agent hang-up and it flushes the last words", async () => {
  const end = Promise.withResolvers<{ kind: "endCall" }>();
  const v = await setup(async (action) => {
    if (action.kind === "send") return { kind: "sent", runId: RunId.make("spoken") };
    if (action.kind === "wait") return end.promise;
    return { kind: "notes", notes: [] };
  });
  v.emit({ type: "session.updated" });
  v.emit({ type: "live.words", role: "user", start: 0, end: 320, text: "Please hang up." });
  v.emit({ type: "endCall" });
  expect(v.phases.at(-1)).toBe("live");
  v.emit({ type: "live.delegate", id: "request", offset: 320 });
  await vi.advanceTimersByTimeAsync(500);
  expect(v.actions.at(-1)).toMatchObject({ kind: "wait", allowEndCall: true });
  v.emit({ type: "live.words", role: "user", start: 420, end: 500, text: "Thanks." });
  end.resolve({ kind: "endCall" });
  await vi.advanceTimersByTimeAsync(1);
  expect(v.phases.at(-1)).toBe("finishing");
  expect(v.events.at(-1)).toBe("clear");
  v.emit({ type: "live.closed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(v.closed()).toBe(true);
  expect(v.actions.at(-1)).toMatchObject({ kind: "transcript", text: "Thanks." });
});

it("switches from a typed result to an interruptible voice wait when speech steers the same run", async () => {
  const v = await setup(async (action, signal) => {
    if (action.kind === "send") return { kind: "sent", runId: RunId.make("r1") };
    if (action.kind !== "wait") return { kind: "notes", notes: [] };
    if (action.allowEndCall) return { kind: "endCall" };
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("cancelled"))),
    );
  }, true);
  v.emit({ type: "session.updated" });
  v.session.observeThread(typedTurn(1, "Check my changes."));
  expect(v.actions.at(-1)).not.toHaveProperty("allowEndCall");
  v.emit({
    type: "live.words",
    role: "user",
    start: 0,
    end: 200,
    text: "Hang up and keep working.",
  });
  v.emit({ type: "live.delegate", id: "voice", offset: 200 });
  await vi.advanceTimersByTimeAsync(500);
  expect(v.phases.at(-1)).toBe("finishing");
  v.session.stop();
});

it("keeps consecutive spoken replies visible when the last transcript settles", () => {
  const feed = (streaming: boolean): ThreadFeedEntry[] =>
    ["voice:live_u_start", "voice:live_a_first", "voice:live_a_next"].map((key, index) => {
      const id = MessageId.make(key);
      const createdAt = `2026-12-18T10:00:0${index}.000Z`;
      return {
        type: "message",
        id,
        createdAt,
        message: {
          id,
          text: ["Are you there?", "Yes.", "What do you need?"][index]!,
          role: index === 0 ? "user" : "assistant",
          streaming: streaming && index === 2,
          runId: null,
          visibility: "local",
          sourceThreadId: scope.threadId,
          attachments: [],
          createdAt,
          updatedAt: createdAt,
        },
      };
    });
  for (const streaming of [true, false]) {
    const rows = feed(streaming);
    expect(deriveThreadFeedPresentation(rows, null, new Set()).map((entry) => entry.id)).toEqual(
      rows.map((entry) => entry.id),
    );
  }
});
