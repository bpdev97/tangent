import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { useQuietThreadProjection } from "../../state/entities";
import {
  LiveSession,
  subscribeVoicePreview,
  withVoicePreview,
  queuedVoiceIds,
  type VoiceHistory,
  savedVoiceNotes,
  watchVoiceHistory,
} from "@t3tools/client-runtime/tangentLive";
import { RegistryContext } from "@effect/atom-react";
import { type TimelineRow } from "./timelineRowContext";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { serverEnvironment } from "../../state/server";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { decisionRows, mergeDecisions } from "./voiceDecisions";

export function useVoiceRows(
  rows: TimelineRow[],
  ref: ScopedThreadRef | null,
  hasEarlier: boolean,
) {
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const registry = useContext(RegistryContext);
  const view = useOwnerWindow();
  const [state, setState] = useState<VoiceHistory>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow this thread's transcript while mounted and refresh on window focus.
  useEffect(() => {
    if (!threadId || !environmentId) return;
    const history = watchVoiceHistory(
      { environmentId, threadId },
      (target, options) =>
        runAtomCommand(registry, serverEnvironment.tangentLive, target, {
          ...options,
          reportFailure: false,
        }),
      setState,
    );
    view.addEventListener("focus", history.refresh);
    return () => {
      view.removeEventListener("focus", history.refresh);
      history.dispose();
    };
  }, [registry, threadId, environmentId, view]);
  const preview = useSyncExternalStore(subscribeVoicePreview, () => LiveSession.previewFor(ref));
  const notes = savedVoiceNotes(state, ref);
  const speech = decisionRows(withVoicePreview(notes, preview) ?? []);
  const thread = useQuietThreadProjection(speech.length ? ref : null);
  return mergeDecisions(rows, speech, hasEarlier, queuedVoiceIds(thread?.projection.runs));
}
