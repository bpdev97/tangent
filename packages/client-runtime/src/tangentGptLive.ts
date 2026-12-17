type Role = "user" | "assistant";
type Speech = {
  role: Role;
  id: string;
  text: string;
  parts: Array<{ start: number; text: string }>;
  createdAt: string;
  start: number;
  end: number;
  claimed: boolean;
};
type Hooks = {
  stamp: () => string;
  later: (ms: number, fn: () => void) => void;
  save: (line: Speech) => void;
  delegate: (task: string, id: string, text: string) => void;
  send: (event: object) => void;
};

// Some transcribers put a space before a sentence stop and omit it after.
// Leave decimals, file names and URLs intact. Dispatch exactly what the chat shows.
function spokenText(raw: string) {
  return raw
    .trim()
    .replace(/ +([.!?…])(?=\p{Lu})/gu, "$1 ")
    .replace(/ +([.,!?…])/gu, "$1");
}

// Group input and output transcripts independently by their provider timestamps.
export class GptConversation {
  private current: Partial<Record<Role, Speech>> = {};
  private recent: Speech[] = [];
  private seen = new Set<string>();
  private seq = 0;
  private readbacks = new Set<string>();
  private statusBeforeAnswer: Speech | undefined;
  rememberReadback(answer: string) {
    // Wait for the next spoken sentence. Flushing on the result itself could
    // also commit a question whose last words are still arriving.
    this.statusBeforeAnswer = this.current.assistant;
    // The full reply already has a row. Only suppress an exact, imminent readback.
    const text = answer.trim();
    if (text && !this.readbacks.has(text)) {
      this.readbacks.add(text);
      this.hooks.later(20000, () => this.readbacks.delete(text));
    }
  }
  result(question: string, answer: string, task: string | null) {
    this.rememberReadback(answer);
    this.update("For " + question.slice(0, 95) + ". Answer: " + answer, true, task);
  }
  private hooks: Hooks;
  constructor(hooks: Hooks) {
    this.hooks = hooks;
  }
  update(text: string, speak = false, task: string | null = null) {
    if (text.trim())
      this.hooks.send({ type: "tangent.update", id: "update_" + ++this.seq, text, speak, task });
  }
  context(raw: string) {
    try {
      const c = JSON.parse(raw);
      const rows = [...(c.voiceHistory ?? []), ...(c.recent ?? [])].sort((a, b) =>
        String(b.at).localeCompare(String(a.at)),
      );
      const history = rows
        .map((m) => m.role + ": " + m.text)
        .join("\n")
        .slice(0, 900);
      this.update("Quoted chat history, most recent first. " + history + "\n" + (c.title ?? ""));
    } catch {
      /* A truncated context must never become an instruction. */
    }
  }
  preview() {
    return Object.values(this.current).flatMap((line) => {
      const text = spokenText(line.text);
      if (!text || /^[.,!?…]+$/u.test(text)) return [];
      if (
        line.role === "assistant" &&
        [...this.readbacks].some((answer) => answer.startsWith(text))
      )
        return [];
      return [{ ...line, text }];
    });
  }
  private flush(role: Role) {
    const line = this.current[role];
    if (!line) return;
    // An answer can settle while the last word of the question is arriving.
    // Publish both rows in conversation order, regardless of timer order.
    const other = role === "user" ? "assistant" : "user";
    const earlier = this.current[other];
    if (earlier && earlier.createdAt < line.createdAt) this.flush(other);
    delete this.current[role];
    if (line === this.statusBeforeAnswer) this.statusBeforeAnswer = undefined;
    const text = spokenText(line.text);
    if (role === "assistant" && this.readbacks.delete(text)) return;
    if (text && !/^[.,!?…]+$/u.test(text)) this.hooks.save({ ...line, text });
  }
  finish() {
    this.flush("user");
    this.flush("assistant");
  }
  words(role: Role, text: string, start: number, end: number) {
    if (!text || end < start) return;
    // Input and output timestamps are independent. A fast answer can begin
    // one or two frames before the question's last word or punctuation.
    const other = role === "user" ? "assistant" : "user";
    const prior = this.current[other];
    const previous = this.current[role];
    const nextTurn =
      previous &&
      prior &&
      prior.start >= previous.end &&
      prior.end <= start &&
      /[\p{L}\p{N}]/u.test(text) &&
      (start - previous.end > 400 || /[.!?…]\s*$/u.test(previous.text));
    if (
      previous &&
      (nextTurn ||
        (previous === this.statusBeforeAnswer &&
          start >= previous.end &&
          /[.!?…。！？]\s*$/u.test(previous.text) &&
          /[\p{L}\p{N}]/u.test(text)) ||
        start - previous.end > 1650 ||
        previous.claimed ||
        previous.text.length + text.length > 15800)
    )
      this.flush(role);
    if (nextTurn) this.flush(other);
    let line = this.current[role];
    if (!line) {
      const createdAt = this.hooks.stamp();
      line = {
        role,
        createdAt,
        id: "gpt_" + createdAt.replace(/\D/g, ""),
        text: "",
        parts: [],
        start,
        end,
        claimed: false,
      };
      // A late input packet may follow the start of the answer on the data
      // channel. For non-overlapping speech, the provider times settle the order.
      // Keep IDs stable for delegation and use the corrected order for display.
      if (
        role === "user" &&
        this.current.assistant === prior &&
        prior &&
        end <= prior.start &&
        start < prior.start
      ) {
        line.createdAt = prior.createdAt;
        prior.createdAt = createdAt;
      }
      this.current[role] = line;
      if (role === "user") {
        this.recent.push(line);
        this.recent = this.recent.slice(-4);
      }
    }
    // Keep equal-offset deltas in wire order. Only rebuild the text for a late packet.
    const last = line.parts.at(-1);
    line.parts.push({ start, text });
    if (last && start < last.start) {
      line.parts.sort((a, b) => a.start - b.start);
      line.text = line.parts.map((part) => part.text).join("");
      line.start = Math.min(line.start, start);
    } else {
      line.text += text;
    }
    line.end = Math.max(line.end, end);
    const length = line.text.length;
    this.hooks.later(1750, () => {
      if (this.current[role] === line && line.text.length === length) this.flush(role);
    });
  }
  task(id: string, offset: number) {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    // Delegation events contain an offset, not a prompt. Allow trailing transcript
    // deltas to arrive, and never dispatch stale, repeated or truncated speech.
    this.hooks.later(420, () => {
      const line = this.recent.findLast((l) => l.start <= offset);
      if (
        !line ||
        offset - line.end > 3500 ||
        line.end > offset + 400 ||
        !line.text.trim() ||
        line.text.length > 8000 ||
        line.text.trimStart().startsWith("/")
      ) {
        this.update("No work was sent. Ask for the request again.", true, id);
        return;
      }
      if (line.claimed) return;
      line.claimed = true;
      if (this.current.user === line) this.flush("user");
      this.hooks.delegate(id, line.id, spokenText(line.text));
    });
  }
}
