import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useFocusEffect } from "@react-navigation/native";
import {
  MessageId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  LiveSession,
  subscribeVoicePreview,
  withVoicePreview,
  mergeVoiceTimeline,
  queuedVoiceIds,
  type VoiceNote,
} from "@t3tools/client-runtime/tangentLive";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { serverEnvironment } from "../../state/server";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "../../state/atom-registry";

type Listener = (env: EnvironmentId, id: ThreadId, notes: ReadonlyArray<VoiceNote>) => void;
const listeners = new Set<Listener>();
export const notifyVoice: Listener = (env, id, notes) => {
  for (const listener of listeners) listener(env, id, notes);
};

function merge(
  feed: ReadonlyArray<ThreadFeedEntry>,
  notes: ReadonlyArray<VoiceNote>,
  threadId: ThreadId,
  queued: ReadonlySet<string>,
) {
  const speech: ThreadFeedEntry[] = [];
  for (const note of notes) {
    if (note.answer) continue;
    const id = MessageId.make("voice:" + note.id);
    const createdAt = note.createdAt ?? note.updatedAt;
    speech.push({
      type: "message",
      id,
      createdAt,
      message: {
        id,
        role: note.role ?? "user",
        text: note.text,
        attachments: [],
        runId: null,
        streaming: false,
        visibility: "local",
        sourceThreadId: threadId,
        createdAt,
        updatedAt: note.updatedAt,
      },
    });
  }
  speech.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return mergeVoiceTimeline<ThreadFeedEntry>(feed, speech, {
    queued,
    message: (entry) => (entry.type === "message" ? entry.message : undefined),
    withWords: (entry, text) =>
      entry.type === "message" ? { ...entry, message: { ...entry.message, text } } : entry,
  });
}
export function useDraftHasSpeech(scope: ScopedThreadRef | null) {
  return useSyncExternalStore(subscribeVoicePreview, () => !!LiveSession.previewFor(scope)?.length);
}
export function useVoiceFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  ref: ScopedThreadRef | null,
  scope: ScopedThreadRef,
) {
  const preview = useSyncExternalStore(subscribeVoicePreview, () => LiveSession.previewFor(scope));
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const [state, set] = useState<{
    env: EnvironmentId;
    id: ThreadId;
    notes: ReadonlyArray<VoiceNote>;
  }>();
  useFocusEffect(
    useCallback(() => {
      if (environmentId === undefined || threadId === undefined) return;
      const controller = new AbortController();
      const receive: Listener = (env, id, notes) => {
        if (env !== environmentId || id !== threadId) return;
        controller.abort();
        set({ env, id, notes });
      };
      listeners.add(receive);
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.tangentLive,
        { environmentId, input: { threadId, action: { kind: "notes" } } },
        { signal: controller.signal, reportFailure: false },
      ).then((result) => {
        if (
          !controller.signal.aborted &&
          result._tag === "Success" &&
          result.value.kind === "notes"
        )
          receive(environmentId, threadId, result.value.notes);
      });
      return () => {
        listeners.delete(receive);
        controller.abort();
      };
    }, [environmentId, threadId]),
  );
  const saved =
    state && state.env === environmentId && state.id === threadId ? state.notes : undefined;
  const notes = useMemo(() => withVoicePreview(saved, preview), [saved, preview]);
  const runs = useQuietThreadStructure(notes?.length ? ref : null)?.projection.runs;
  const id = scope.threadId;
  return useMemo(
    () => (notes?.length ? merge(feed, notes, id, queuedVoiceIds(runs)) : feed),
    [id, notes, feed, runs],
  );
}
