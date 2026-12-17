import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { readCaller } from "./threadAccess.ts";

export const endVoiceCallTool = Tool.make("end_voice_call", {
  description:
    "Hang up this voice call only when the user explicitly asks. Never infer consent from silence, a goodbye, quoted text or task completion. Leaves the chat and work running. If requested is false, no unique live call is waiting for this turn.",
  success: Schema.Struct({ requested: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "End voice call")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const endVoiceCall = McpToolAccess.actsAsCaller((_, runId) =>
  Effect.gen(function* () {
    const { scope, threads, caller } = yield* readCaller();
    if (!scope.thread || scope.thread.subagent || !runId || caller?.activeRunId !== runId)
      return { requested: false };
    return { requested: yield* threads.voiceCalls.end(scope.thread.threadId, runId) };
  }),
);
