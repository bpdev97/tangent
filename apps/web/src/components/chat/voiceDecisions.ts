import { MessageId, type ScopedThreadRef } from "@t3tools/contracts";
import { mergeVoiceTimeline, type VoiceNote } from "@t3tools/client-runtime/tangentLive";
import type { MessagesTimelineRow as Row } from "./MessagesTimeline.logic";

type VoiceRow = Extract<Row, { kind: "message" }>;
type Listener = (notes: ReadonlyArray<VoiceNote>) => void;
const listeners = new Set<{ scope: ScopedThreadRef; notify: Listener }>();
export function subscribeDecisions(scope: ScopedThreadRef, notify: Listener) {
  const entry = { scope, notify };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}
export function publishDecisions(ref: ScopedThreadRef, notes: ReadonlyArray<VoiceNote>) {
  for (const { scope, notify } of listeners) {
    if (scope.environmentId === ref.environmentId && scope.threadId === ref.threadId) notify(notes);
  }
}
export function decisionRows(notes: ReadonlyArray<VoiceNote>): VoiceRow[] {
  const rows: VoiceRow[] = [];
  for (const { id, role: speaker, text, answer, updatedAt, createdAt = updatedAt } of notes) {
    // Keep each pair together, even when the later question finishes first.
    for (const role of answer ? (["user", "assistant"] as const) : ([speaker ?? "user"] as const)) {
      const key = (role === "user" ? "tangent-decision:" : "tangent-answer:") + id;
      rows.push({
        kind: "message",
        id: key,
        createdAt,
        message: {
          id: MessageId.make(key),
          role,
          text: role === "user" ? text : (answer ?? text),
          ...(role === "user" ? { createdBy: "user" as const } : {}),
          createdAt,
          updatedAt,
          runId: null,
          streaming: false,
        },
        showAssistantCopyButton: role === "assistant",
        assistantCopyStreaming: false,
        showAssistantMeta: false,
      });
    }
  }
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
// Preserve timeline row identities and order. Keep older decisions off unloaded history pages.
export function mergeDecisions(
  rows: Row[],
  decisions: VoiceRow[],
  hasEarlier: boolean,
  queued?: ReadonlySet<string>,
): Row[] {
  if (!decisions.length) return rows;
  return mergeVoiceTimeline<Row>(rows, decisions, {
    queued,
    hasEarlier,
    message: (row) => (row.kind === "message" ? row.message : undefined),
    withWords: (row, text) =>
      row.kind === "message" ? { ...row, message: { ...row.message, text } } : row,
  });
}
