import { useState, useSyncExternalStore } from "react";
import { useQuietThreadProjection } from "../../state/entities";
import {
  LiveSession,
  subscribeVoicePreview,
  withVoicePreview,
  queuedVoiceIds,
  type VoiceNote,
} from "@t3tools/client-runtime/tangentLive";
import { useEffect, useEffectEvent } from "react";
import { type TimelineRow } from "./timelineRowContext";
import { useAtomCommand } from "../../state/use-atom-command";
import { serverEnvironment } from "../../state/server";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { decisionRows, mergeDecisions, subscribeDecisions } from "./voiceDecisions";

export function useVoiceRows(
  rows: TimelineRow[],
  ref: ScopedThreadRef | null,
  hasEarlier: boolean,
) {
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const command = useAtomCommand(serverEnvironment.tangentLive, { reportFailure: false });
  const read = useEffectEvent((scope: ScopedThreadRef, signal: AbortSignal) =>
    command(
      {
        environmentId: scope.environmentId,
        input: { threadId: scope.threadId, action: { kind: "notes" } },
      },
      { signal },
    ),
  );
  const [state, setState] = useState<{
    ref: ScopedThreadRef;
    notes: readonly VoiceNote[];
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize persisted messages on thread switches, focus and completed writes.
  useEffect(() => {
    if (!threadId || !environmentId) return;
    const scope = { environmentId, threadId };
    let pending: AbortController | undefined;
    const show = (list: ReadonlyArray<VoiceNote>) => {
      pending?.abort();
      setState({ ref: scope, notes: list });
    };
    const refresh = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void read(scope, controller.signal).then((result) => {
        if (
          !controller.signal.aborted &&
          result._tag === "Success" &&
          result.value.kind === "notes"
        )
          show(result.value.notes);
      });
    };
    const unsubscribe = subscribeDecisions(scope, show);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      pending?.abort();
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [threadId, environmentId]);
  const current =
    state?.ref.threadId === threadId && state?.ref.environmentId === environmentId ? state : null;
  const preview = useSyncExternalStore(subscribeVoicePreview, () => LiveSession.previewFor(ref));
  const notes = current?.notes;
  const speech = decisionRows(withVoicePreview(notes, preview) ?? []);
  const thread = useQuietThreadProjection(speech.length ? ref : null);
  return mergeDecisions(rows, speech, hasEarlier, queuedVoiceIds(thread?.projection.runs));
}
