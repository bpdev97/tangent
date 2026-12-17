/* oxlint-disable t3code/no-untranslated-copy -- Personal Live controls use English outside the upstream catalogs. */
import { publishVoiceHistory, type VoiceNote } from "./tangentVoiceHistory.ts";
export {
  watchVoiceHistory,
  savedVoiceNotes,
  type VoiceHistory,
  type VoiceNote,
} from "./tangentVoiceHistory.ts";
import { GptConversation } from "./tangentGptLive.ts";
export { mergeVoiceTimeline } from "./tangentTimeline.ts";
export { openRtc, type RtcAudio } from "./tangentRtc.ts";
export {
  createVideoShare,
  type VideoControls,
  type VideoSource,
  type VideoState,
} from "./tangentVideo.ts";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TangentLiveInput, TangentLiveResult } from "@t3tools/contracts/rpc";

export type LiveCall = (
  action: TangentLiveInput["action"],
  signal: AbortSignal,
) => Promise<TangentLiveResult>;
export interface LiveTransport {
  start(listening: () => void): Promise<void>;
  send(message: string): void;
  end?(): void;
  release?(): void;
  clear(): void;
  close(): void;
}
export type OpenLive = (
  receive: (data: string) => void,
  fail: (message: string) => void,
) => LiveTransport;
export const voiceNotice = "Talk with OpenAI using this chat’s context.";

// A single in-flight create owns promotion. Never route an ambiguous creation to another thread.
export function draftLive(call: LiveCall, create: (title: string) => Promise<void>): LiveCall {
  let creating: Promise<void> | undefined;
  return async (action, signal) => {
    if (action.kind === "connect") {
      const result = await call({ ...action, draft: true, context: true }, signal);
      // A promoted draft may still be on screen before the projection catches
      // up. Only existing chats can return a context on this exact thread ID.
      if (result.kind === "connected" && result.context !== undefined)
        creating ??= Promise.resolve();
      return result;
    }
    if (!creating) {
      if (action.kind !== "send" && action.kind !== "transcript")
        return { kind: "reply", text: "New conversation. No previous messages or pending work." };
      creating = create(
        action.kind === "transcript" && action.role === "assistant"
          ? "Voice conversation"
          : Array.from(action.text.replace(/\s+/g, " ")).slice(0, 75).join(""),
      );
    }
    await creating;
    if (signal.aborted) throw Error("Call ended");
    return call(action, signal);
  };
}
export type LivePhase = "off" | "connecting" | "listening" | "live" | "working" | "finishing";
// Native queued rows already own Send now/Edit/Cancel. A transcript must
// not render another copy. Never deduplicate by text or by time.
export function queuedVoiceIds(
  runs?: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "userMessageId">>,
) {
  const ids = new Set<string>();
  for (const run of runs ?? []) {
    if (run.status !== "queued" || !run.userMessageId.startsWith("tangent-live:")) continue;
    const id = run.userMessageId.split(":").at(-1);
    if (id?.startsWith("live_u_")) ids.add(id);
  }
  return ids;
}
const noteId = (role: "user" | "assistant", item: string) =>
  (role === "user" ? "live_u_" : "live_a_") + item;

const previewListeners = new Set<() => void>();
export function subscribeVoicePreview(notify: () => void) {
  previewListeners.add(notify);
  return () => {
    previewListeners.delete(notify);
  };
}
function notifyPreview() {
  for (const listener of previewListeners) listener();
}

export function withVoicePreview(
  saved: readonly VoiceNote[] | undefined,
  preview: readonly VoiceNote[] | undefined,
) {
  if (!preview?.length) return saved;
  if (!saved?.length) return preview;
  const ids = new Set(saved.map((note) => note.id));
  return [...saved, ...preview.filter((note) => !ids.has(note.id))];
}

let active: LiveSession | undefined;
export class LiveSession {
  private transport?: LiveTransport;
  private controller = new AbortController();
  private pending = new Map<string, string>();
  private watchedRuns = new Set<string>();
  private typedWaits = new Map<RunId, AbortController>();
  private writes = Promise.resolve();
  private failedSave = false;
  private scope: ScopedThreadRef | undefined;
  private saving = new Map<string, VoiceNote>();
  private preview: readonly VoiceNote[] = [];
  private previewScheduled = false;
  static previewFor(scope: ScopedThreadRef | null) {
    return scope &&
      active?.scope?.environmentId === scope.environmentId &&
      active.scope.threadId === scope.threadId
      ? active.preview
      : undefined;
  }
  private schedulePreview() {
    if (!this.scope || this.previewScheduled || this.stopped) return;
    this.previewScheduled = true;
    // Coalesce data-channel deltas so a word split across packets costs one feed update.
    this.later(100, () => {
      this.previewScheduled = false;
      this.preview = [
        ...this.saving.values(),
        ...this.gpt.preview().map(({ role, id, text, createdAt }) => ({
          id: noteId(role, id),
          role,
          text,
          createdAt,
          updatedAt: createdAt,
        })),
      ];
      notifyPreview();
    });
  }
  private lastTime = 0;
  private stamp() {
    // oxlint-disable-next-line effecttsgo/global-date -- Timestamp a synchronous media callback before async transcription.
    this.lastTime = Math.max(this.lastTime + 1, Date.now());
    // oxlint-disable-next-line effecttsgo/global-date -- Convert the ordered media timestamp to the chat wire format.
    return new Date(this.lastTime).toISOString();
  }
  private async writeTranscript(
    action: Extract<TangentLiveInput["action"], { kind: "transcript" }>,
  ) {
    const signal = new AbortController().signal;
    try {
      return await this.call(action, signal);
    } catch {
      // A dropped receipt can mean the insert already succeeded. Only this
      // idempotent transcript write is safe to retry. Never resend a request.
      // oxlint-disable-next-line effecttsgo/global-timers -- Let a disconnected host resume, even if media has ended.
      await new Promise<void>((resolve) => setTimeout(resolve, 450));
      return this.call(action, signal);
    }
  }
  private saveFailure() {
    if (this.failedSave) return;
    this.failedSave = true;
    if (!this.stopped && !this.finishing)
      this.update(
        this.pending.size ? "working" : "live",
        "Couldn’t save part of the conversation. The call is still connected.",
      );
  }
  private persist(role: "user" | "assistant", item: string, text: string, createdAt: string) {
    if (!text.trim() || !/^[a-z0-9_-]{1,235}$/i.test(item)) {
      this.saveFailure();
      return;
    }
    const id = noteId(role, item);
    this.saving.set(id, { id, role, text, createdAt, updatedAt: createdAt });
    this.schedulePreview();
    // Completed turns may outlive the microphone. A save can never dispatch work.
    this.writes = this.writes
      .then(async () => {
        const saved = await this.writeTranscript({
          kind: "transcript",
          id,
          role,
          text: text.trim(),
          createdAt,
        });
        if (saved.kind !== "notes") return this.saveFailure();
        if (this.scope) publishVoiceHistory(this.scope, saved.notes);
      })
      .catch(() => this.saveFailure())
      .finally(() => {
        this.saving.delete(id);
        this.schedulePreview();
        this.drain();
      });
  }
  private drain() {
    if (this.finishing && !this.drainingGpt && !this.saving.size) this.stop();
  }
  private finishing = false;
  private ready = false;
  private initial = "";
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly client: "web" | "mobile";
  private readonly call: LiveCall;
  private readonly update: (phase: LivePhase, error?: string) => void;
  private readonly activity: (jobs: number) => void;
  private readonly gpt: GptConversation;
  constructor(
    client: "web" | "mobile",
    call: LiveCall,
    update: (phase: LivePhase, error?: string) => void,
    activity: (jobs: number) => void = () => {},
  ) {
    this.client = client;
    this.call = call;
    this.update = update;
    this.activity = activity;
    this.gpt = new GptConversation({
      stamp: () => this.stamp(),
      later: (ms, fn) => this.later(ms, fn),
      save: (line) => this.persist(line.role, line.id, line.text, line.createdAt),
      send: (event) => this.send(event),
      delegate: (task, id, text) => void this.delegateGpt(task, id, text),
    });
  }
  private get stopped() {
    return this.controller.signal.aborted;
  }
  private later(ms: number, fn: () => void) {
    // oxlint-disable-next-line effecttsgo/global-timers -- Media callbacks run on the platform event loop and are cleared together on stop.
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.stopped) fn();
    }, ms);
    this.timers.add(timer);
  }
  private readonly tasks = new Map<string, string>();
  private drainingGpt = false;
  private async delegateGpt(task: string, id: string, text: string) {
    if (this.stopped || this.finishing) return;
    // The agent reads voice history on start. Do not race the preceding transcript write.
    await this.writes;
    if (this.stopped || this.finishing) return;
    const result = await this.call(
      { kind: "send", client: this.client, id: "live_u_" + id, text },
      this.controller.signal,
    ).catch(() => null);
    if (this.stopped || this.finishing) return;
    if (result?.kind !== "sent") {
      this.gpt.update(
        result?.kind === "blocked"
          ? "Waiting for approval in the app."
          : "Delivery unconfirmed. Check the chat before retrying.",
        true,
        task,
      );
      return;
    }
    const updating = this.watchedRuns.has(result.runId);
    if (updating && !this.pending.has(result.runId)) {
      // A very fast turn can finish before a steering receipt comes back.
      this.gpt.update(
        "The current request has already finished. Do not send it again.",
        false,
        task,
      );
      return;
    }
    if (updating) this.pending.set(result.runId, text);
    this.tasks.set(result.runId, task);
    // A spoken correction can join a typed run. Replace its read-only wait immediately.
    this.typedWaits.get(result.runId)?.abort();
    this.gpt.update(
      result.queued
        ? "Request accepted and queued behind current work."
        : updating
          ? "Update accepted as part of the same work. Do not repeat it."
          : "Request accepted. Work started.",
      false,
      task,
    );
    this.follow(result.runId, text);
  }
  async start(open: OpenLive, options?: { draft: boolean; scope?: ScopedThreadRef }) {
    if (this.stopped || this.transport) return;
    // A promoted draft can first appear in the projection WITH its first typed
    // run already present. Only existing threads should baseline that run away.
    if (options?.draft) this.lastOrdinal = 0;
    active?.stop();
    this.scope = options?.scope;
    active = this;
    this.update("connecting");
    this.later(30000, () => {
      if (!this.ready) this.stop("Timed out connecting to Live.");
    });
    this.later(30 * 60 * 1000, () => this.stop("Live reached its 30-minute limit."));
    try {
      const result = await this.call(
        { kind: "connect", context: true, provider: "openai" },
        this.controller.signal,
      );
      if (this.stopped) return;
      if (result.kind !== "connected")
        return this.stop(
          result.kind === "error" ? result.message : "Live isn't available on this host.",
        );
      this.initial = result.context ?? "";
      this.transport = open(this.receive, this.stop);
      await this.transport.start(() => {
        if (!this.stopped && !this.ready) this.update("listening");
      });
    } catch {
      this.stop("Couldn't start Live. Check microphone access, network and host version.");
    }
  }
  readonly stop = (error?: string) => {
    if (this.stopped) return;
    if (active === this) {
      active = undefined;
      notifyPreview();
    }
    this.gpt.finish();
    this.controller.abort();
    for (const wait of this.typedWaits.values()) wait.abort();
    this.typedWaits.clear();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    try {
      this.transport?.close();
    } finally {
      this.update(
        "off",
        error ??
          (this.failedSave
            ? "Part of this conversation couldn’t be transcribed or saved."
            : undefined),
      );
    }
  };
  finish() {
    if (this.stopped) return;
    if (this.finishing || !this.ready) return this.stop();
    this.transport?.release?.();
    this.transport?.clear();
    this.finishing = true;
    this.update("finishing");
    this.drainingGpt = true;
    this.transport?.end?.();
    this.later(2100, () => {
      this.gpt.finish();
      this.drainingGpt = false;
      this.drain();
    });
    this.later(12500, () => this.stop("The last part of the conversation may be missing."));
  }
  private send(data: object) {
    if (!this.stopped) this.transport?.send(JSON.stringify(data));
  }
  private readonly receive = (data: string) => {
    if (this.stopped) return;
    let e: unknown;
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    if (!e || typeof e !== "object" || !("type" in e)) return;
    if (e.type === "error")
      return this.stop("Live voice failed. Check provider access and billing.");
    if (e.type === "session.updated") {
      if (!this.ready) {
        this.ready = true;
        if (this.initial) this.gpt.context(this.initial);
        this.update("live");
      }
      return;
    }
    if (!this.ready) return;
    const event = e as Record<string, unknown>;
    if (
      event.type === "live.words" &&
      (event.role === "user" || event.role === "assistant") &&
      typeof event.text === "string" &&
      typeof event.start === "number" &&
      typeof event.end === "number"
    ) {
      if (!this.finishing || event.role === "user") {
        this.gpt.words(event.role, event.text, event.start, event.end);
        this.schedulePreview();
      }
    } else if (
      event.type === "live.delegate" &&
      typeof event.id === "string" &&
      typeof event.offset === "number" &&
      !this.finishing
    )
      this.gpt.task(event.id, event.offset);
    else if (event.type === "live.closed") {
      if (!this.finishing) return this.stop();
      this.gpt.finish();
      this.drainingGpt = false;
      this.drain();
    }
  };
  private setActivity() {
    if (this.stopped || this.finishing) return;
    this.activity(this.pending.size);
    this.update(this.pending.size ? "working" : "live");
  }
  // Observe only newly submitted chat turns. Reuse the same result path for
  // voice and keyboard, even when the projection arrives ahead of the send receipt.
  private lastOrdinal: number | undefined;
  observeThread({
    runs,
    messages,
  }: {
    runs: ReadonlyArray<
      Pick<OrchestrationV2Run, "id" | "ordinal" | "userMessageId" | "delegatedTaskId">
    >;
    messages: ReadonlyArray<
      Pick<
        OrchestrationV2ConversationMessage,
        | "id"
        | "role"
        | "createdBy"
        | "creationSource"
        | "text"
        | "scheduledTaskId"
        | "notification"
        | "workflowScript"
        | "senderThreadId"
        | "linkedSender"
        | "delegatedCompletion"
      >
    >;
  }) {
    if (this.stopped || this.finishing) return;
    const previous = this.lastOrdinal;
    let next = previous ?? 0;
    let missing = false;
    for (const run of runs) {
      if (run.ordinal <= (previous ?? 0)) continue;
      next = Math.max(next, run.ordinal);
      if (
        previous === undefined ||
        run.delegatedTaskId ||
        run.userMessageId.startsWith("tangent-live:")
      )
        continue;
      const m = messages.findLast((message) => message.id === run.userMessageId);
      // The run and its message can arrive in separate projection updates.
      if (!m) {
        missing = true;
        continue;
      }
      if (
        m.role !== "user" ||
        m.createdBy !== "user" ||
        (m.creationSource !== "web" && m.creationSource !== "mobile") ||
        m.notification ||
        m.workflowScript ||
        m.scheduledTaskId ||
        m.senderThreadId ||
        m.linkedSender ||
        m.delegatedCompletion ||
        !m.text.trim() ||
        m.text.trimStart().startsWith("/")
      )
        continue;
      this.follow(run.id, m.text.slice(0, 8000));
    }
    if (!missing) this.lastOrdinal = next;
  }
  private follow(runId: RunId, question: string) {
    if (this.watchedRuns.has(runId)) return;
    this.watchedRuns.add(runId);
    this.pending.set(runId, question);
    this.setActivity();
    void this.watch(runId).catch(() =>
      this.report(runId, "Lost contact. Check the thread for the result."),
    );
  }
  // Only follow visible assistant prose on a run we explicitly dispatched or followed.
  // Never relay reasoning, tool payloads, subagent output or the rest of the timeline.
  private readonly progress = new Map<
    string,
    {
      sent: Map<string, string>;
      spoken: string | undefined;
      cooling: boolean;
      deferred?: OrchestrationV2ProjectedTurnItem;
      count: number;
    }
  >();
  observeProgress(rows: readonly OrchestrationV2ProjectedTurnItem[]) {
    if (this.stopped || this.finishing) return;
    for (const [runId, question] of this.pending) {
      const row = rows.findLast(
        ({ item }) =>
          item.type === "assistant_message" && item.runId === runId && item.parentItemId === null,
      );
      if (!row || row.item.type !== "assistant_message" || row.item.textOmitted) continue;
      const item = row.item;
      const state = this.progress.get(runId) ?? {
        sent: new Map<string, string>(),
        cooling: false,
        count: 0,
        spoken: undefined,
      };
      if (state.count >= 8) continue;
      if (state.cooling) {
        state.deferred = row;
        continue;
      }
      const previous = state.sent.get(item.id) ?? "";
      if (!item.text.startsWith(previous)) continue;
      const pending = item.text.slice(previous.length);
      // Allow a full sentence or paragraph, never an unfinished token or code block.
      const chunk = item.streaming
        ? pending.match(/^[\s\S]*?(?:[.!?。！？](?=\s)|\n\n)/u)?.[0]
        : pending;
      if (!chunk?.trim() || chunk.includes("```") || chunk.length > 1200) continue;
      const answer = item.phase === "partial_answer" || item.phase === "final_answer";
      const speak = answer && !state.spoken && new TextEncoder().encode(chunk).length <= 320;
      if (speak) {
        state.spoken = chunk.trim();
        this.gpt.rememberReadback(chunk);
      }
      state.sent.set(item.id, previous + chunk);
      state.cooling = true;
      state.count++;
      this.progress.set(runId, state);
      this.later(2500, () => {
        state.cooling = false;
        if (state.deferred && this.progress.get(runId) === state) {
          const last = state.deferred;
          delete state.deferred;
          this.observeProgress([last]);
        }
      });
      this.gpt.update(
        "For " +
          question.slice(0, 60) +
          (speak ? ". Finding: " : ". Progress only: ") +
          chunk.trim(),
        speak,
        this.tasks.get(runId) ?? null,
      );
    }
  }
  private async watch(runId: RunId) {
    while (!this.stopped && !this.finishing) {
      const allowEndCall = this.tasks.has(runId);
      const typed = allowEndCall ? undefined : new AbortController();
      if (typed) this.typedWaits.set(runId, typed);
      let result: TangentLiveResult;
      try {
        result = await this.call(
          { kind: "wait", runId, ...(allowEndCall ? { allowEndCall } : {}) },
          typed?.signal ?? this.controller.signal,
        );
      } catch (error) {
        if (typed?.signal.aborted) continue;
        throw error;
      } finally {
        this.typedWaits.delete(runId);
      }
      if (typed?.signal.aborted) continue;
      if (this.stopped || this.finishing) return;
      if (allowEndCall && result.kind === "endCall") return this.finish();
      if (result.kind === "waiting") continue;
      return this.report(
        runId,
        result.kind === "reply" ? result.text : "Check the thread for the result.",
      );
    }
  }
  private report(runId: string, text: string) {
    if (this.stopped || this.finishing) return;
    const question = this.pending.get(runId);
    this.pending.delete(runId);
    this.setActivity();

    const task = this.tasks.get(runId) ?? null;
    this.tasks.delete(runId);
    const spoken = this.progress.get(runId)?.spoken;
    this.progress.delete(runId);
    const remaining =
      spoken && text.trim().startsWith(spoken) ? text.trim().slice(spoken.length).trim() : text;
    if (remaining) this.gpt.result(question ?? "earlier request", remaining, task);
  }
}
