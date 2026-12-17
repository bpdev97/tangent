export const previewText =
  "Read the following exactly, without an introduction or explanation: <say>Hi, this is how I sound. What would you like to work on today?</say>";

const validId = (x: unknown): x is string =>
  typeof x === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(x);
// Audio and video use WebRTC. The only client data we append are bounded
// updates about this conversation or work dispatched to the current chat.
export function toGpt(raw: string | Uint8Array) {
  if (typeof raw !== "string" || raw.length > 50000) return null;
  try {
    const e = JSON.parse(raw);
    if (
      e.type === "tangent.update" &&
      validId(e.id) &&
      (e.task === null || validId(e.task)) &&
      typeof e.text === "string" &&
      typeof e.speak === "boolean"
    ) {
      // Live limits each append to 500 tokens. Bound arbitrary Unicode by bytes.
      const content = new TextDecoder()
        .decode(new TextEncoder().encode(e.text).subarray(0, 480))
        .replace(/\uFFFD$/u, "");
      return JSON.stringify({
        type: e.speak ? "session.commentary.append" : "session.thinking.append",
        event_id: e.id,
        delegation_id: e.task,
        content,
      });
    }
  } catch {
    return null;
  }
  return null;
}

export function fromGpt(data: string) {
  try {
    const e = JSON.parse(data);
    switch (e.type) {
      case "session.started":
        return { type: "session.updated" };
      case "session.input_transcript.delta":
      case "session.output_transcript.delta":
        if (
          typeof e.delta === "string" &&
          e.delta.length <= 16000 &&
          Number.isFinite(e.start_ms) &&
          Number.isFinite(e.end_ms) &&
          e.start_ms >= 0 &&
          e.end_ms >= e.start_ms
        )
          return {
            type: "live.words",
            role: e.type === "session.input_transcript.delta" ? "user" : "assistant",
            text: e.delta,
            start: e.start_ms,
            end: e.end_ms,
          };
        break;
      case "session.delegation.created":
        if (
          e.delegation?.target === "client" &&
          validId(e.delegation.id) &&
          Number.isFinite(e.offset_ms) &&
          e.offset_ms >= 0
        )
          return { type: "live.delegate", id: e.delegation.id, offset: e.offset_ms };
        break;
      case "session.paused":
        return { type: "live.standby", paused: true };
      case "session.resumed":
        return { type: "live.standby", paused: false };
      case "session.closed":
        return { type: "live.closed" };
      case "error":
        return { type: "error" };
      default:
        return null;
    }
  } catch {
    // Drop malformed data. Only an explicit provider error should end a call.
    return null;
  }
  return null;
}
