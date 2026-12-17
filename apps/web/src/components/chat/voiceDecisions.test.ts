import { MessageId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import {
  mergeDecisions,
  decisionRows,
  subscribeDecisions,
  publishDecisions,
} from "./voiceDecisions";

it("keeps a decision as a runless user message at its original point after an edit", () => {
  const timeline = decisionRows([
    { id: "first", text: "First", updatedAt: "2026-01-01" },
    { id: "last", text: "Last", updatedAt: "2026-01-04" },
  ]);
  const decisions = decisionRows([
    { id: "new", text: "Let's go with violet.", createdAt: "2026-01-03", updatedAt: "2026-01-05" },
    { id: "legacy", text: "Use the same logo.", updatedAt: "2026-01-02" },
  ]);
  const merged = mergeDecisions(timeline, decisions, false);
  expect(merged[0]).toBe(timeline[0]);
  expect(merged[1]).toMatchObject({
    kind: "message",
    message: { text: "Use the same logo.", role: "user", runId: null },
  });
  expect(merged[2]).toMatchObject({
    message: { text: "Let's go with violet.", role: "user", streaming: false },
  });
  expect(merged[3]).toBe(timeline[1]);
  expect(mergeDecisions(timeline.slice(1), decisions, true)).toEqual(timeline.slice(1));
  expect(mergeDecisions(timeline, [], false)).toBe(timeline);
});
it("limits saved transcript events to the exact thread and environment and stops on unmount", () => {
  const scope = { threadId: ThreadId.make("a"), environmentId: EnvironmentId.make("host") };
  const show = vi.fn();
  const unsubscribe = subscribeDecisions(scope, show);
  publishDecisions({ ...scope, environmentId: EnvironmentId.make("other") }, []);
  publishDecisions({ ...scope, threadId: ThreadId.make("b") }, []);
  publishDecisions(scope, []);
  unsubscribe();
  publishDecisions(scope, []);
  expect(show).toHaveBeenCalledExactlyOnceWith([]);
});

it("keeps each question next to its cited answer when results arrive in reverse order", () => {
  const rows = decisionRows([
    { id: "web_a", text: "Switch?", answer: "First result", createdAt: "01", updatedAt: "04" },
    { id: "web_b", text: "Xbox?", answer: "Second result", createdAt: "02", updatedAt: "03" },
  ]);
  expect(rows.map((row) => [row.message.role, row.message.text])).toEqual([
    ["user", "Switch?"],
    ["assistant", "First result"],
    ["user", "Xbox?"],
    ["assistant", "Second result"],
  ]);
});

it("shows the actual words and only one user row for an expanded follow-up", () => {
  const speech = decisionRows([
    { id: "live_a_one", role: "assistant", text: "Sure", updatedAt: "03", createdAt: "02" },
    { id: "live_u_two", role: "user", text: "And Xbox?", updatedAt: "05", createdAt: "03" },
  ]);
  const [run] = decisionRows([{ id: "two", text: "Can I play on Xbox?", updatedAt: "04" }]);
  const merged = mergeDecisions(
    [
      {
        ...run!,
        message: { ...run!.message, id: MessageId.make("tangent-live:thread:live_u_two") },
      },
    ],
    speech,
    false,
  );
  expect(merged.map((r) => r.kind === "message" && [r.message.role, r.message.text])).toEqual([
    ["assistant", "Sure"],
    ["user", "And Xbox?"],
  ]);
});
it("shows only the native queue control until delivery, preserving repeated words from other turns", () => {
  const text = "I’d want to use it in Zen";
  const decisions = decisionRows([
    { id: "live_u_gpt_1", text, updatedAt: "01" },
    { id: "live_u_gpt_2", text, updatedAt: "02" },
  ]);
  const pending = new Set(["live_u_gpt_2"]);
  expect(mergeDecisions([], decisions, false, pending)).toEqual([decisions[0]]);
  expect(mergeDecisions([], decisions, false)).toEqual(decisions);
  const entry = decisions[1]!;
  const native = {
    ...entry,
    message: {
      ...entry.message,
      id: MessageId.make("tangent-live:thread:live_u_gpt_2"),
      text: "Updated before sending",
    },
  };
  expect(mergeDecisions([native], decisions, false)).toEqual([decisions[0], native]);
});

it("keeps the scanner follow-up ahead of the acknowledgment even when work appears before dispatch", () => {
  const transcript = decisionRows([
    { id: "live_a_gpt_result", role: "assistant", text: "It’s on sale.", updatedAt: "01" },
    { id: "live_u_gpt_reviews", role: "user", text: "Hmm. Is it any good?", updatedAt: "02" },
    { id: "live_a_gpt_reply", role: "assistant", text: "I’ll check reviews.", updatedAt: "03" },
    { id: "live_u_gpt_again", role: "user", text: "Is it any good?", updatedAt: "06" },
  ]);
  const [work, request, answer] = decisionRows([
    { id: "progress", text: "Earlier progress", role: "assistant", updatedAt: "04" },
    { id: "reviews", text: "Hmm. Is it any good?", updatedAt: "05" },
    { id: "answer", text: "Reviews", role: "assistant", updatedAt: "07" },
  ]);
  const native = {
    ...request!,
    message: { ...request!.message, id: MessageId.make("tangent-live:thread:live_u_gpt_reviews") },
  };
  const expected = [transcript[0], work, native, transcript[2], transcript[3], answer];
  expect(mergeDecisions([work!, native, answer!], transcript, false)).toEqual(expected);
  expect(mergeDecisions([native], transcript, false, new Set(["live_u_gpt_reviews"]))).toEqual([
    transcript[0],
    native,
    transcript[2],
    transcript[3],
  ]);
});
