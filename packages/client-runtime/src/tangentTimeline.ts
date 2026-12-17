// Tangent(FORK-LIVE-001): merge settled speech into the native thread on all clients.
type Line = { readonly id: string; readonly role: string; readonly text: string };
type Dated = { readonly createdAt: string | null };

// Both transcript formats use the original utterance ID as the final key segment.
// A delegated question also has a native row, timestamped when the host accepted it.
// Use that row as an anchor. An acknowledgment can be spoken before acceptance, or
// even before intervening work events, but must never overtake its own question.
export function mergeVoiceTimeline<Row extends Dated>(
  rows: readonly Row[],
  speech: readonly Row[],
  options: {
    readonly message: (row: Row) => Line | undefined;
    readonly withWords: (row: Row, text: string) => Row;
    readonly queued: ReadonlySet<string> | undefined;
    readonly hasEarlier?: boolean;
  },
): Row[] {
  const words = new Map<string, Row>();
  for (const row of speech) {
    const message = options.message(row);
    if (message?.role !== "user") continue;
    const id = message.id.split(":").at(-1);
    if (id?.startsWith("live_u_")) words.set(id, row);
  }
  const anchors = new Map<Row, number>();
  const native = rows.map((row, index) => {
    const message = options.message(row);
    if (message?.role !== "user" || !message.id.startsWith("tangent-live:")) return row;
    const id = message.id.split(":").at(-1)!;
    const question = words.get(id);
    if (!question) return row;
    anchors.set(question, index);
    // Only legacy runs expanded spoken requests into a different written prompt.
    return id.startsWith("live_u_gpt_")
      ? row
      : options.withWords(row, options.message(question)!.text);
  });
  // An unsent request already has a native queue control. Do not consume other
  // identical phrases (or a just-delivered question during a queue transition).
  for (const id of options.queued ?? []) {
    const question = words.get(id);
    if (question && !anchors.has(question)) anchors.set(question, -1);
  }
  const first = options.hasEarlier ? rows.find((row) => row.createdAt)?.createdAt : undefined;
  const result: Row[] = [];
  let i = 0;
  for (let j = 0; j <= native.length; j++) {
    const row = native[j];
    while (i < speech.length) {
      const next = speech[i]!;
      const anchor = anchors.get(next);
      if (anchor !== undefined) {
        if (anchor >= j) break;
      } else if (!first || next.createdAt! >= first) {
        if (row && (!row.createdAt || next.createdAt! >= row.createdAt)) break;
        result.push(next);
      }
      i++;
    }
    if (row) result.push(row);
  }
  return result;
}
