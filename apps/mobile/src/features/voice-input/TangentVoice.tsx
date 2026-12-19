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
import { secondTick } from "@t3tools/client-runtime/clock";
import { draftRouteIdentity, type NewTaskDraftRouteParams } from "../threads/thread-route-state";
import { environmentSession } from "../../state/session";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { useIsFocused } from "@react-navigation/native";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type RefObject,
} from "react";
import { AppState, Platform, View } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as Haptics from "expo-haptics";
import { startCallActivity } from "./tangentCallActivity";
import type { ComposerEditorHandle } from "../../components/ComposerEditor";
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
import { useComposerBottomInset } from "../../components/ComposerSurface";

import { appAtomRegistry } from "../../state/atom-registry";
import { runSpeech } from "./voiceDestination";
import { saveMobilePreferences, mobilePreferencesAtom } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { notifyVoice } from "./voiceTimeline";
import { type EnvironmentId, liveChoice } from "@t3tools/contracts";

type VoiceProps = {
  environmentId: EnvironmentId;
  selectedThread: EnvironmentThreadShell;
  hidden: boolean;
  isDraft?: boolean;
  onVoiceCreated?: (() => void) | undefined;
  canOperateThread: boolean;
  connectionState: RemoteClientConnectionState;
};
type VoiceRoute = { environmentId?: string; threadId?: string; draft?: NewTaskDraftRouteParams };
type ActiveCall = {
  environmentId: EnvironmentId;
  threadId: EnvironmentThreadShell["id"];
  draftKey: string | undefined;
  live: LiveSession;
  mute: (value: boolean) => void;
};
const VoiceContext = createContext<{
  active: ActiveCall | null;
  start: ((props: VoiceProps) => void) | undefined;
  controls: ComponentProps<typeof PhoneCallControls> | null;
  setInline: (inline: boolean) => void;
} | null>(null);

export function useCallCamera() {
  const video = useContext(VoiceContext)?.controls?.video;
  return video?.phase === "sharing" && video.source === "camera" ? video : null;
}

export function useTangentVoice(
  props: VoiceProps,
  editor: RefObject<ComposerEditorHandle | null>,
  focused: boolean,
) {
  const host = useContext(VoiceContext);
  const active = host?.active;
  const setInline = host?.setInline;
  const { environmentId, selectedThread, canOperateThread, hidden, connectionState } = props;
  const ownsCall = active?.environmentId === environmentId && active.threadId === selectedThread.id;
  const inline = ownsCall && !hidden;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move controls to the route while the composer is absent.
  useLayoutEffect(() => {
    if (!inline || !setInline) return;
    setInline(true);
    return () => setInline(false);
  }, [inline, setInline]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A changed draft or revoked permission must release capture.
  useLayoutEffect(() => {
    if (active && (!ownsCall || (!canOperateThread && connectionState === "connected")))
      active.live.stop();
  }, [active, ownsCall, canOperateThread, connectionState]);
  const start = host?.start;
  const controls = inline ? host?.controls : null;
  const [opening, setOpening] = useState(false);
  if (opening && (focused || !controls)) setOpening(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the native editor after its row has been laid out.
  useLayoutEffect(() => {
    if (!opening || focused || !controls) return;
    const frame = requestAnimationFrame(() => editor.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [opening, focused, controls, editor]);
  const typing = focused || opening;
  const toggle = () => {
    if (typing) {
      setOpening(false);
      editor.current?.blur();
    } else setOpening(true);
  };
  return {
    start:
      start &&
      !hidden &&
      (!props.isDraft || props.onVoiceCreated) &&
      canOperateThread &&
      connectionState === "connected"
        ? () => {
            editor.current?.blur();
            start(props);
          }
        : undefined,
    collapsed: !!controls && !typing,
    controls: controls ? <PhoneCallControls {...controls} keyboard={{ typing, toggle }} /> : null,
  };
}

function CallFooter({ children }: { children: ReactNode }) {
  const bottom = useComposerBottomInset();
  return (
    <View className="bg-card px-3 pt-2" style={{ paddingBottom: bottom }}>
      {children}
    </View>
  );
}

export function TangentVoiceHost({
  route = {},
  children,
}: {
  route: VoiceRoute | undefined;
  children: ReactNode;
}) {
  const focused = useIsFocused();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const settings = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const hosts = settings?.tangentVoiceHosts;
  const enabled = Platform.OS === "ios" && focused && settings?.tangentLiveEnabled !== false;
  const speakTyped = settings?.tangentSpeakTyped !== false;
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [inline, setInline] = useState(false);
  const [muted, setMuted] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const draftKey = route.draft ? draftRouteIdentity(route.draft) : undefined;
  const sameRoute =
    active &&
    (draftKey !== undefined
      ? draftKey === active.draftKey
      : active.environmentId === route.environmentId && active.threadId === route.threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Navigation owns the call even while the screen is loading.
  useLayoutEffect(() => {
    if (active && (!enabled || !sameRoute)) active.live.stop();
  }, [active, enabled, sameRoute]);
  const [standby, setStandby] = useState(false);
  const [audio, setAudio] = useState<PhoneAudio | null>(null);
  const [video, setVideo] = useState<PhoneVideoState>({ phase: "off" });
  const activity = useRef<ReturnType<typeof startCallActivity>>(undefined);
  const session = useRef<LiveSession | null>(null);
  const [phase, setPhase] = useState<LivePhase>("off");
  const create = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const command = useAtomCommand(serverEnvironment.tangentLive, { reportFailure: false });
  const connected = phase === "working" || phase === "live";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow draft promotion and title changes on the Lock Screen.
  useEffect(() => {
    const card = activity.current;
    if (!connected || !active || !card) return;
    return appAtomRegistry.subscribe(
      environmentThreadShells.quietThreadShellAtom(active),
      (thread) => {
        if (thread) card.rename(thread.title);
      },
      { immediate: true },
    );
  }, [connected, active]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow this chat only while the call is connected.
  useEffect(() => {
    if (!connected || !speakTyped || !active || draftKey !== undefined) return;
    const { environmentId, threadId, live } = active;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId }),
      (thread) => {
        if (thread) live.observeThread(thread.projection);
      },
      { immediate: true },
    );
  }, [connected, speakTyped, active, draftKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow visible agent text only during a requested job.
  useEffect(() => {
    if (phase !== "working" || !active) return;
    const { environmentId, threadId, live } = active;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.visibleTurnItemsAtom({ environmentId, threadId }),
      (rows) => live.observeProgress(rows),
      { immediate: true },
    );
  }, [phase, active]);
  const start = ({ environmentId, selectedThread, isDraft, onVoiceCreated }: VoiceProps) => {
    if (session.current || !enabled || !settings || AppState.currentState === "background") return;
    const choice = liveChoice(settings);
    const threadId = selectedThread.id;
    const consent = hosts?.includes(environmentId) === true;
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
    let connectedAt: number | undefined;
    let microphone: PhoneAudio | undefined;
    const mute = (value: boolean) => {
      if (!microphone || session.current !== live) return;
      microphone.mute(value);
      setMuted(value);
      activity.current?.mute(value);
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
        if (session.current !== live) return;
        if ((next === "live" || next === "working") && connectedAt === undefined) {
          connectedAt = secondTick.getSnapshot();
          setStartedAt(connectedAt);
          activity.current = startCallActivity(
            connectedAt,
            isDraft ? "" : selectedThread.title,
            mute,
            () => live.finish(),
          );
        }
        if (next === "finishing" || next === "off") {
          activity.current?.end();
          activity.current = undefined;
        }
        if (next === "off") {
          setActive(null);
          setStartedAt(0);
          setMuted(false);
          session.current = null;
          setAudio(null);
          setStandby(false);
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
          setVideo(state);
        });
        microphone = media;
        setAudio(media);
        return media;
      },
      { tuning: choice.tuning, onStandby: setStandby },
    );
    session.current = live;
    setActive({ environmentId, threadId, draftKey, live, mute });
    if (consent) void live.start(open, { draft: !!draft, scope: { environmentId, threadId } });
    else
      Dialog.alert("Start live voice?", voiceNotice, [
        { text: "Cancel", style: "cancel", onPress: () => live.stop() },
        {
          text: "Start",
          onPress: () => {
            if (session.current !== live || AppState.currentState === "background") return;
            void save({ tangentVoiceHosts: [...(hosts ?? []), environmentId] });
            void live.start(open, { draft: !!draft, scope: { environmentId, threadId } });
          },
        },
      ]);
  };
  const background = useEffectEvent(() => {
    // Keep a connected audio session on lock. Never start capture while away.
    if (!connected) {
      if (phase !== "finishing") active?.live.stop();
      return;
    }
    if (!isSharingScreen(video)) audio?.video?.stop();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop pending capture and camera on lock, release everything on leaving the route.
  useLayoutEffect(() => {
    if (!active) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") background();
    });
    return () => {
      active.live.stop();
      sub.remove();
    };
  }, [active]);

  const controls =
    phase !== "off" && active && sameRoute
      ? {
          phase,
          standby,
          video,
          audio,
          muted,
          onMute: active.mute,
          startedAt,
          onEnd: () => active.live.finish(),
        }
      : null;
  return (
    <VoiceContext
      value={{
        active,
        start: enabled && settings && !active ? start : undefined,
        controls,
        setInline,
      }}
    >
      {children}
      {controls && !inline ? (
        <CallFooter>
          <PhoneCallControls {...controls} />
        </CallFooter>
      ) : null}
    </VoiceContext>
  );
}
