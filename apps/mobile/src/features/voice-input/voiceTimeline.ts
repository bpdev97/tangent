import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  LiveSession,
  subscribeVoicePreview,
  withVoicePreview,
  mergeVoiceTimeline,
  queuedVoiceIds,
  type VoiceNote,
  type VoiceHistory,
  savedVoiceNotes,
  watchVoiceHistory,
} from "@t3tools/client-runtime/tangentLive";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { serverEnvironment } from "../../state/server";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "../../state/atom-registry";

// LegendList learns one height per type. Separate short acknowledgments from longer
// speech without fixing the measured height or changing type as a reply streams.
export function spokenReplyType(text: string, width: number) {
  const approximateLines = Math.ceil((text.length * 8) / Math.max(1, width));
  return "voice:" + Math.min(5, Math.floor(approximateLines / 3));
}

function merge(
  feed: ReadonlyArray<ThreadFeedEntry>,
  notes: ReadonlyArray<VoiceNote>,
  threadId: ThreadId,
  queued: ReadonlySet<string>,
  preview: readonly VoiceNote[] | undefined,
  hasEarlier: boolean,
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
        streaming: preview?.includes(note) ?? false,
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
    hasEarlier,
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
  hasEarlier: boolean,
) {
  const preview = useSyncExternalStore(subscribeVoicePreview, () => LiveSession.previewFor(scope));
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const [state, set] = useState<VoiceHistory>();
  useFocusEffect(
    useCallback(() => {
      if (environmentId === undefined || threadId === undefined) return;
      return watchVoiceHistory(
        { environmentId, threadId },
        (target, options) =>
          runAtomCommand(appAtomRegistry, serverEnvironment.tangentLive, target, {
            ...options,
            reportFailure: false,
          }),
        set,
      ).dispose;
    }, [environmentId, threadId]),
  );
  const saved = savedVoiceNotes(state, ref);
  const notes = useMemo(() => withVoicePreview(saved, preview), [saved, preview]);
  const runs = useQuietThreadStructure(notes?.length ? ref : null)?.projection.runs;
  const id = scope.threadId;
  return useMemo(
    () =>
      notes?.length ? merge(feed, notes, id, queuedVoiceIds(runs), preview, hasEarlier) : feed,
    [id, notes, feed, runs, preview, hasEarlier],
  );
}
