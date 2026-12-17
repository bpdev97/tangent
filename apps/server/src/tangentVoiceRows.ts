import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as SqlClient from "effect/sql/SqlClient";
import type { McpAppModelContextEntry } from "./mcpApps/McpAppModelContext.ts";

export function voiceContextText(entry: McpAppModelContextEntry) {
  if (entry.server !== "tangent.voice" || !entry.itemId.startsWith("voice-live_"))
    return entry.text;
  return JSON.stringify({
    voiceHistory: entry.itemId.startsWith("voice-live_a_") ? "assistant" : "user",
    at: entry.tool.split("|")[1],
    text: entry.text.slice(0, 1200),
  });
}

// The timeline survives /clear. Only the two forms of model input join
// upstream's boundary, so a fresh chat cannot recall older speech.
export const voiceRows = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  scope: "timeline" | "context",
) => sql`
  SELECT item_id, server, tool, text, updated_at FROM mcp_app_model_context
  ${scope === "context" ? sql`CROSS JOIN boundary` : sql``}
  WHERE thread_id=${threadId} AND item_id GLOB 'voice-*'
    AND ${
      scope === "context"
        ? sql`server='tangent.voice' AND
          (tool=CAST(boundary.min_ordinal AS TEXT) OR tool GLOB (boundary.min_ordinal || '|*'))`
        : sql`(server='tangent.voice' OR (server='tangent.web' AND json_valid(text)))`
    }`;

// A dispatched utterance already enters the model as a native user message.
// Live needs its timestamp, but the coding provider should not see it twice.
export const modelVoiceRows = (sql: SqlClient.SqlClient, threadId: ThreadId) => sql`
  SELECT * FROM (${voiceRows(sql, threadId, "context")}) AS speech
  WHERE item_id NOT GLOB 'voice-live_u_gpt_*' OR NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_messages AS msg
    WHERE msg.message_id='tangent-live:' || ${threadId} || ':' || substr(speech.item_id,7)
      AND msg.thread_id=${threadId} AND msg.role='user'
  )
  ORDER BY CASE WHEN instr(tool,'|')>0 THEN substr(tool,instr(tool,'|')+1) ELSE updated_at END DESC,
    item_id DESC LIMIT 24`;
