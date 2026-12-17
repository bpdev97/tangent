// Tangent(FORK-LIVE-001)
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TangentLiveInput, TangentLiveResult } from "@t3tools/contracts/rpc";
import type { AtomCommandResult } from "./state/runtime.ts";

export type VoiceNote = Extract<TangentLiveResult, { kind: "notes" }>["notes"][number];
export type VoiceHistory = ScopedThreadRef & { readonly notes: readonly VoiceNote[] };
type Listener = (history: VoiceHistory) => void;
type ReadNotes = (
  target: { environmentId: ScopedThreadRef["environmentId"]; input: TangentLiveInput },
  options: { signal: AbortSignal },
) => Promise<AtomCommandResult<TangentLiveResult, unknown>>;

const listeners = new Set<Listener>();

export function savedVoiceNotes(history: VoiceHistory | undefined, scope: ScopedThreadRef | null) {
  return scope &&
    history?.threadId === scope.threadId &&
    history.environmentId === scope.environmentId
    ? history.notes
    : undefined;
}

export function publishVoiceHistory(scope: ScopedThreadRef, notes: readonly VoiceNote[]) {
  const history = { ...scope, notes };
  for (const listener of listeners) listener(history);
}

// Subscribe before reading. A completed append returns the full transcript and supersedes
// any older read, even if the transport delivers its response after cancellation.
export function watchVoiceHistory(scope: ScopedThreadRef, read: ReadNotes, show: Listener) {
  let pending: AbortController | undefined;
  const receive = (history: VoiceHistory) => {
    if (!savedVoiceNotes(history, scope)) return;
    pending?.abort();
    show(history);
  };
  const refresh = () => {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const { environmentId, threadId } = scope;
    void read(
      { environmentId, input: { threadId, action: { kind: "notes" } } },
      { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted || result._tag !== "Success" || result.value.kind !== "notes")
        return;
      pending = undefined;
      show({ ...scope, notes: result.value.notes });
    });
  };
  listeners.add(receive);
  refresh();
  return {
    refresh,
    dispose() {
      listeners.delete(receive);
      pending?.abort();
    },
  };
}
