/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls stay outside upstream catalogs. */
import {
  LiveSession,
  draftLive,
  type LiveCall,
  voiceNotice,
  type LivePhase,
  openRtc,
} from "@t3tools/client-runtime/tangentLive";
import { getEnvironmentSpeechStreamUrl } from "@t3tools/client-runtime/voice-input";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentSession } from "../../state/session";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as Haptics from "expo-haptics";
import { PhoneCallControls } from "./PhoneCallControls";
import {
  phoneRtc,
  phoneAudio,
  type PhoneAudio,
  type PhoneVideoState,
  isSharingScreen,
} from "./tangentRtc";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerActionButton } from "../../components/ComposerToolbar";

import { appAtomRegistry } from "../../state/atom-registry";
import { runSpeech } from "./voiceDestination";
import { saveMobilePreferences, mobilePreferencesAtom } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { notifyVoice } from "./voiceTimeline";
import { type EnvironmentId, liveChoice } from "@t3tools/contracts";

export function useTangentVoice({
  environmentId,
  selectedThread,
  hidden,
  isDraft,
  onVoiceCreated,
  canOperateThread,
  connectionState,
}: {
  environmentId: EnvironmentId;
  selectedThread: EnvironmentThreadShell;
  hidden: boolean;
  isDraft?: boolean;
  onVoiceCreated?: (() => void) | undefined;
  canOperateThread: boolean;
  connectionState: RemoteClientConnectionState;
}) {
  const threadId = selectedThread.id;
  const focused = useIsFocused();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const hosts = AsyncResult.isSuccess(preferences)
    ? preferences.value.tangentVoiceHosts
    : undefined;
  const consent = hosts?.includes(environmentId) === true;
  const enabled =
    Platform.OS === "ios" &&
    !hidden &&
    (!isDraft || !!onVoiceCreated) &&
    canOperateThread &&
    connectionState === "connected" &&
    AsyncResult.isSuccess(preferences) &&
    preferences.value.tangentLiveEnabled !== false;
  const owner = focused && enabled ? scopedThreadKey(environmentId, threadId) : null;
  const speakTyped =
    AsyncResult.isSuccess(preferences) && preferences.value.tangentSpeakTyped !== false;
  const choice = liveChoice(AsyncResult.isSuccess(preferences) ? preferences.value : undefined);
  const [standby, setStandby] = useState(false);
  const [audio, setAudio] = useState<PhoneAudio | null>(null);
  const [video, setVideo] = useState<PhoneVideoState>({ phase: "off" });
  const sharingScreen = useRef(false);
  const session = useRef<LiveSession | null>(null);
  const [phase, setPhase] = useState<LivePhase>("off");
  const create = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const command = useAtomCommand(serverEnvironment.tangentLive, { reportFailure: false });
  const connected = phase === "working" || phase === "live";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow this chat only while the call is connected.
  useEffect(() => {
    if (!connected || !speakTyped || !threadId || isDraft) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId }),
      (thread) => {
        if (thread) session.current?.observeThread(thread.projection);
      },
      { immediate: true },
    );
  }, [connected, speakTyped, environmentId, threadId, isDraft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow visible agent text only during a requested job.
  useEffect(() => {
    if (phase !== "working") return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.visibleTurnItemsAtom({ environmentId, threadId }),
      (rows) => session.current?.observeProgress(rows),
      { immediate: true },
    );
  }, [phase, environmentId, threadId]);
  const start = () => {
    if (session.current || !owner) return;
    const draft =
      isDraft && onVoiceCreated ? { thread: selectedThread, open: onVoiceCreated } : null;
    const rtc = phoneRtc();
    if (!rtc) {
      Dialog.alert(
        "Update Tangent",
        "Install the latest iPhone build to use OpenAI voice and camera.",
      );
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const request: LiveCall = async (action, signal) => {
      const result = await command({ environmentId, input: { threadId, action } }, { signal });
      if (result._tag === "Failure") throw new Error("Host unavailable");
      return result.value;
    };
    const live = new LiveSession(
      "mobile",
      draft
        ? draftLive(request, async (title) => {
            const {
              projectId,
              branch,
              worktreePath,
              modelSelection,
              runtimeMode,
              interactionMode,
            } = draft.thread;
            const result = await create({
              environmentId,
              input: {
                title,
                threadId,
                creationSource: "mobile",
                projectId,
                branch,
                worktreePath,
                modelSelection,
                runtimeMode,
                interactionMode,
              },
            });
            if (result._tag === "Failure") throw Error("Unable to start a chat");
            if (session.current === live) draft.open();
          })
        : request,
      (next, error) => {
        if (next === "off") {
          session.current = null;
          setAudio(null);
          setStandby(false);
          sharingScreen.current = false;
          setVideo({ phase: "off" });
        }
        setPhase(next);
        if (error) Dialog.alert(next === "off" ? "Live voice stopped" : "Live voice", error);
      },
      (list) => notifyVoice(environmentId, threadId, list),
    );
    const ticket = async () => {
      const connection = appAtomRegistry.get(
        environmentSession.preparedConnectionValueAtom(environmentId),
      );
      if (connection._tag === "None") throw new Error("Host disconnected");
      return runSpeech(getEnvironmentSpeechStreamUrl(connection.value));
    };
    const open = openRtc(
      ticket,
      choice.voice,
      (_, fail) => {
        requireOptionalNativeModule<{ preferCallSpeaker?(): void }>(
          "TangentLiveAudio",
        )?.preferCallSpeaker?.();
        const media = phoneAudio(rtc, fail, (state) => {
          if (session.current !== live) return;
          sharingScreen.current = isSharingScreen(state);
          setVideo(state);
          // Stopping via Control Center must not leave the mic live in another app.
          if (!sharingScreen.current && AppState.currentState === "background") live.stop();
        });
        setAudio(media);
        return media;
      },
      { tuning: choice.tuning, onStandby: setStandby },
    );
    session.current = live;
    if (consent) void live.start(open, { draft: !!draft });
    else
      Dialog.alert("Start live voice?", voiceNotice, [
        { text: "Cancel", style: "cancel", onPress: () => live.stop() },
        {
          text: "Start",
          onPress: () => {
            if (session.current !== live || AppState.currentState === "background") return;
            void save({ tangentVoiceHosts: [...(hosts ?? []), environmentId] });
            void live.start(open, { draft: !!draft });
          },
        },
      ]);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A confirmed screen share is the only call allowed to follow the user to another app.
  useEffect(() => {
    if (!owner) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background" && !sharingScreen.current) session.current?.stop();
    });
    return () => {
      session.current?.stop();
      sub.remove();
    };
  }, [owner]);

  return {
    start: owner && phase === "off" ? start : undefined,
    controls:
      phase === "off" ? null : (
        <PhoneCallControls
          phase={phase}
          standby={standby}
          video={video}
          audio={audio}
          onEnd={() => session.current?.finish()}
        />
      ),
  };
}

export function StartVoiceButton({
  size,
  onPress,
}: {
  size: "regular" | "large";
  onPress: () => void;
}) {
  return (
    <ComposerActionButton
      accessibilityLabel="Start voice call"
      icon="waveform"
      size={size}
      onPress={onPress}
    />
  );
}
