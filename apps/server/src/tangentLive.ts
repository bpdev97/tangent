import { RunId, CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type TangentLiveInput, type TangentLiveResult } from "@t3tools/contracts/rpc";
import type * as SqlClient from "effect/sql/SqlClient";
import { appendTranscript, readNotes } from "./tangentVoiceNotes.ts";
import { threadBoundary } from "./mcpApps/McpAppModelContext.ts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { readLiveKey } from "./tangentLiveKeys.ts";
import type { ThreadManagementService } from "./orchestration-v2/ThreadManagementService.ts";

type Threads = Pick<
  ThreadManagementService["Service"],
  "getThreadShell" | "sendToThread" | "waitForThread" | "getProjectThreadRecords" | "voiceCalls"
>;
const serializeContext = (value: unknown) => JSON.stringify(value).slice(0, 32000);
const failure = (message: string): TangentLiveResult => ({ kind: "error", message });

export const handleLive = Effect.fn("TangentLive.handle")(
  function* (input: TangentLiveInput, threads: Threads, baseDir: string, sql: SqlClient.SqlClient) {
    const { threadId, action } = input;
    const thread = yield* threads.getThreadShell(threadId);
    if (action.kind === "connect" && action.draft && !thread) {
      return (yield* readLiveKey(baseDir))
        ? { kind: "connected" as const }
        : failure("Add your OpenAI key in Settings → Voice on this host.");
    }
    if (!thread || thread.archivedAt !== null) return failure("Open an active thread to use Live.");
    if (action.kind === "notes")
      return { kind: "notes" as const, notes: yield* readNotes(sql, threadId) };
    if (action.kind === "transcript") {
      const notes = yield* appendTranscript(sql, threadId, action);
      return notes
        ? { kind: "notes" as const, notes }
        : failure("The speaker and transcript ID don’t match.");
    }
    if (thread.pendingRuntimeRequest && action.kind === "send") {
      return { kind: "blocked" as const };
    }
    const projectId = thread.projectId;
    if (action.kind === "connect") {
      if (!(yield* readLiveKey(baseDir)))
        return failure("Add your OpenAI key in Settings → Voice on this host.");
      if (!action.context) return { kind: "connected" as const };
      const status = thread.pendingRuntimeRequest
        ? "Waiting for you to respond in the app"
        : (thread.activityRunStatus ?? thread.status);
      const notes = yield* readNotes(sql, threadId, "context");
      const runs = yield* sql<{ id: string }>`${threadBoundary(sql, threadId)}
        SELECT run_id AS id FROM orchestration_v2_projection_runs CROSS JOIN boundary
        WHERE thread_id=${threadId} AND ordinal>=min_ordinal AND status NOT IN ('rolled_back','queued') ORDER BY ordinal DESC LIMIT 6`;
      const recent = runs.length
        ? (yield* threads.getProjectThreadRecords({ threadId, projectId }, ["messages"], {
            messageRunIds: runs.map((r) => RunId.make(r.id)),
            recentMessageLimit: 10,
          })).messages
        : [];
      // The thread's native copy can be accepted after a spoken answer. Keep the
      // user's words at speech time even on a new call, and send them just once.
      const heard = new Map(
        notes
          .filter((n) => n.id.startsWith("live_u_gpt_"))
          .map((n) => ["tangent-live:" + threadId + ":" + n.id, n.createdAt]),
      );
      const messages = recent
        .filter(
          (m) =>
            !m.streaming &&
            !m.workflowScript &&
            !m.notification &&
            !m.scheduledTaskId &&
            !m.senderThreadId &&
            m.role !== "system",
        )
        .slice(-6);
      const recorded = new Set(messages.map((m) => String(m.id)));
      const context = serializeContext({
        asOfUtc: DateTime.formatIso(yield* DateTime.now),
        title: thread.title.slice(0, 180),
        status,
        voiceHistory: notes
          .filter((n) => !n.answer && !recorded.has("tangent-live:" + threadId + ":" + n.id))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .slice(-24)
          .map((n) => ({
            role: "role" in n ? n.role : "user",
            text: n.text.slice(0, 750),
            at: n.createdAt,
          })),
        recent: messages.map((m) => ({
          role: m.role,
          text: m.text.slice(0, 650),
          at: heard.get(m.id) ?? m.createdAt,
        })),
      });
      return { kind: "connected" as const, context };
    }
    if (action.kind === "send") {
      const id = `tangent-live:${threadId}:${action.id}`;
      // Older GPT-Live clients forced queue even for corrections. Use the
      // ordinary steering policy and one command ID for the utterance.
      const mode = action.id.startsWith("live_u_gpt_") ? "auto" : (action.route ?? "auto");
      const sent = yield* threads.sendToThread({
        threadId,
        projectId,
        createdBy: "user",
        creationSource: action.client,
        ...(action.modelSelection &&
        (mode === "queue" || (mode === "auto" && thread.activityRunStatus !== "running"))
          ? { modelSelection: action.modelSelection }
          : {}),
        mode,
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        text: action.text,
        attachments: [],
      });
      return { kind: "sent" as const, runId: sent.run.id, queued: sent.run.status === "queued" };
    }
    if (action.kind !== "wait") return failure("Unknown Live action.");
    const waiting = threads.waitForThread({
      threadId,
      projectId,
      runId: action.runId,
      timeoutMs: 10000,
      untilDelegatedWorkSettled: true,
    });
    const result = yield* action.allowEndCall
      ? threads.voiceCalls.wait(threadId, action.runId, waiting)
      : waiting;
    if ("kind" in result) return result;
    if (result.timedOut) return { kind: "waiting" as const };
    const run = result.resultRun ?? result.run;
    if (!run || run.status !== "completed")
      return {
        kind: "reply" as const,
        text: `The run ended with status ${run?.status ?? "unknown"}. Check the thread.`,
      };
    const { messages } = yield* threads.getProjectThreadRecords(
      { threadId, projectId },
      ["messages"],
      { runIds: [run.id] },
    );
    const last = messages.findLast(
      (m) => m.runId === run.id && m.role === "assistant" && !m.streaming && m.text.trim(),
    );
    return {
      kind: "reply" as const,
      text: last?.text.slice(0, 6000) || "The run completed without a text reply.",
    };
  },
  Effect.orElseSucceed(() =>
    failure("Live couldn't reach this thread. Check its status and permissions."),
  ),
);
