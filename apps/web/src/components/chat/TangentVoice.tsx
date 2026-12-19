/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls stay outside upstream catalogs. */
import {
  LiveSession,
  draftLive,
  voiceNotice,
  type LivePhase,
  type VideoState,
  openRtc,
} from "@t3tools/client-runtime/tangentLive";
import { getEnvironmentSpeechStreamUrl } from "@t3tools/client-runtime/voice-input";
import { environmentSession } from "../../state/session";
import type { EnvironmentId, ModelSelection, ThreadId } from "@t3tools/contracts";
import { useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { rtcAudio, type MicControls } from "./tangentRtcAudio";
import { createPortal } from "react-dom";
import { AudioLinesIcon } from "lucide-react";
import { VoiceCallBar } from "./VoiceCallBar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { publishDecisions } from "./voiceDecisions";
import type { TangentLiveInput } from "@t3tools/contracts";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useQuietThreadShellSelector } from "../../state/entities";
import {
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  useComposerDraftStore,
  type DraftId,
} from "../../composerDraftStore";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import type { CreateThreadInput } from "@t3tools/client-runtime/operations";
import { useNavigate } from "@tanstack/react-router";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { liveChoice, liveProviderName } from "@t3tools/contracts";
const icon =
  "inline-flex items-center justify-center rounded-full size-8 hover:bg-foreground/10 transition-colors disabled:opacity-50";
export function TangentVoice({
  environmentId,
  threadId,
  enabled: available,
  children,
  dock,
  modelSelection,
  draft: candidate,
}: {
  modelSelection: ModelSelection;
  draft:
    | (Pick<
        CreateThreadInput,
        "projectId" | "modelSelection" | "runtimeMode" | "branch" | "worktreePath"
      > & { id: DraftId })
    | null;
  environmentId: EnvironmentId;
  threadId: ThreadId | null;
  enabled: boolean;
  children: ReactNode;
  dock: HTMLDivElement | null;
}) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  // Creating a voice-only chat does not have to change the draft URL.
  // Once its thread exists, all subsequent calls use that thread.
  const promoted = useQuietThreadShellSelector(
    candidate && threadId ? { environmentId, threadId } : null,
    (shell) => shell !== null,
  );
  const draft = promoted ? null : candidate;
  const create = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const command = useAtomCommand(serverEnvironment.tangentLive, { reportFailure: false });
  const enabled =
    useClientSettings((settings) => settings.tangentLiveEnabled !== false) && available;
  const speakTyped = useClientSettings((settings) => settings.tangentSpeakTyped !== false);
  const choice = useClientSettings(liveChoice);
  const hosts = useClientSettings((s) => s.tangentVoiceHosts);
  const consent = hosts?.includes(environmentId) === true;
  // The media session outlives renders, including switches between coding models.
  const selection = useRef(modelSelection);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the active media callback on the latest committed composer selection.
  useLayoutEffect(() => {
    selection.current = modelSelection;
  }, [modelSelection]);
  const session = useRef<LiveSession | null>(null);
  const [standby, setStandby] = useState(false);
  const errorToast = useRef<string | null>(null);
  const mic = useRef<MicControls | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const bars = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<LivePhase>("off");
  const [asking, setAsking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [pendingJobs, setPendingJobs] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const cancelHold = () => clearTimeout(timer.current);
  const active = phase !== "off";
  const [video, setVideo] = useState<VideoState<MediaStream>>({ phase: "off" });
  const connected = phase === "working" || phase === "live";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow this chat only while the call is connected.
  useEffect(() => {
    if (!connected || !speakTyped || !threadId || draft) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId }),
      (thread) => {
        if (thread) session.current?.observeThread(thread.projection);
      },
      { immediate: true },
    );
  }, [connected, speakTyped, environmentId, threadId, draft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the active call's pending runs need streaming text.
  useEffect(() => {
    if (!connected || !threadId || pendingJobs === 0) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.visibleTurnItemsAtom({ environmentId, threadId }),
      (rows) => session.current?.observeProgress(rows),
      { immediate: true },
    );
  }, [connected, pendingJobs, environmentId, threadId]);
  async function request(action: TangentLiveInput["action"], signal?: AbortSignal) {
    if (!threadId) throw Error("No thread");
    if (action.kind === "send" && action.route !== "steer")
      action = { ...action, modelSelection: selection.current };
    const result = await command(
      { environmentId, input: { threadId, action } },
      signal ? { signal } : undefined,
    );
    if (result._tag === "Failure") throw Error("Host unavailable");
    return result.value;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The keyed composer owns this thread's notes and live media.
  useEffect(() => {
    if (!threadId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setAsking(false);
      if (session.current) {
        event.preventDefault();
        mic.current?.release();
        session.current.finish();
      }
    };
    const leave = () => {
      clearTimeout(timer.current);
      session.current?.stop();
    };
    // A call belongs to the chat. Background tabs, hidden windows and
    // minimization keep its connection, mute state and chosen media intact.
    view.addEventListener("keydown", onKey);
    view.addEventListener("pagehide", leave);
    return () => {
      leave();
      view.removeEventListener("keydown", onKey);
      view.removeEventListener("pagehide", leave);
    };
  }, [threadId, view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Display a clock only while connected.
  useEffect(() => {
    if (!connected) return;
    const started = Date.now();
    const clock = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(clock);
  }, [connected]);
  function start(accepted = false) {
    if (!threadId || !enabled || session.current) return;
    if (!consent && !accepted) {
      setAsking(true);
      return;
    }
    if (errorToast.current) {
      toastManager.close(errorToast.current);
      errorToast.current = null;
    }
    if (!consent)
      void updateClientSettings({ tangentVoiceHosts: [...(hosts ?? []), environmentId] });
    setAsking(false);
    setMuted(false);
    setStandby(false);
    setElapsed(0);
    const levels: number[] = [];
    const live = new LiveSession(
      "web",
      draft
        ? draftLive(request, async (title) => {
            const original = useComposerDraftStore.getState().getDraftSession(draft.id);
            if (
              !original ||
              original.threadId !== threadId ||
              original.environmentId !== environmentId ||
              original.promotedTo
            )
              throw Error("Draft changed");
            markPromotedDraftThreadByRef({ environmentId, threadId });
            const result = await create({
              environmentId,
              input: {
                threadId,
                title,
                creationSource: "web",
                projectId: draft.projectId,
                modelSelection: draft.modelSelection,
                runtimeMode: draft.runtimeMode,
                interactionMode: DEFAULT_INTERACTION_MODE,
                branch: draft.branch,
                worktreePath: draft.worktreePath,
              },
            });
            if (result._tag === "Failure") {
              restoreFailedDraftThread(draft.id, original, threadId);
              throw Error("Unable to create voice chat");
            }
          })
        : request,
      (next, error) => {
        setPhase(next);
        if (next === "off") {
          session.current = null;
          mic.current = null;
          setVideo({ phase: "off" });
        }
        if (error)
          errorToast.current = toastManager.add({
            type: "error",
            title: next === "off" ? "Voice call ended" : "Voice call",
            description: error,
          });
      },
      (list) => {
        if (threadId) publishDecisions({ environmentId, threadId }, list);
      },
      setPendingJobs,
    );
    const ticket = async () => {
      const connection = appAtomRegistry.get(
        environmentSession.preparedConnectionValueAtom(environmentId),
      );
      if (connection._tag === "None") throw Error("Host disconnected");
      return runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(connection.value));
    };
    const levelChanged = (level: number) => {
      const meter = bars.current;
      if (!meter) return;
      levels.unshift(level);
      levels.length = Math.min(levels.length, meter.children.length);
      for (const [i, bar] of Array.from(meter.children).entries()) {
        if (bar instanceof HTMLElement)
          bar.style.transform = "scaleY(" + (0.14 + 0.86 * (levels[i] ?? 0)) + ")";
      }
    };
    const open = openRtc(
      ticket,
      choice.voice,
      (_, fail) => {
        const audio = rtcAudio(fail, levelChanged, setVideo);
        mic.current = audio;
        return audio;
      },
      { tuning: choice.tuning, onStandby: setStandby },
    );
    session.current = live;
    void live.start(open, { draft: !!draft, scope: { environmentId, threadId } });
  }
  const panel = asking ? (
    <div className="mx-2 mt-2 rounded-xl border border-border bg-muted/40 p-4 text-sm">
      <div className="flex items-center gap-2 font-semibold">
        <AudioLinesIcon size={17} /> {draft ? "Start a voice chat" : "Talk in this thread"}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{voiceNotice}</p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          className="me-auto text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => {
            setAsking(false);
            void navigate({ to: "/settings/voice", hash: "voice-live" });
          }}
        >
          {liveProviderName} · Voice settings
        </button>
        <button
          type="button"
          className="rounded-lg px-3 py-1.5 text-xs hover:bg-foreground/5"
          onClick={() => setAsking(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background"
          disabled={!enabled}
          onClick={() => start(true)}
        >
          Start voice
        </button>
      </div>
    </div>
  ) : active ? (
    <VoiceCallBar
      phase={phase}
      elapsed={elapsed}
      pendingJobs={pendingJobs}
      standby={standby}
      muted={muted}
      bars={bars}
      mic={mic}
      video={video}
      onMute={(mute) => {
        mic.current?.mute(mute);
        setMuted(mute);
      }}
      onEnd={() => session.current?.finish()}
    />
  ) : null;
  return (
    <>
      {dock && panel ? createPortal(panel, dock) : null}
      {!active && enabled && threadId && !asking && (
        <SharedTooltipTrigger
          label="Talk with this thread"
          render={
            <button
              type="button"
              aria-label="Start live voice"
              className={icon}
              onClick={() => start()}
            >
              <AudioLinesIcon size={17} aria-hidden="true" />
            </button>
          }
        />
      )}
      {!active &&
        (enabled && threadId ? (
          <span
            className="inline-flex"
            aria-description="Hold for live voice or press Shift Enter"
            onPointerDownCapture={(e) => {
              if (e.button === 0) {
                cancelHold();
                held.current = false;
                timer.current = setTimeout(() => {
                  held.current = true;
                  start();
                }, 500);
              }
            }}
            onClickCapture={(event) => {
              // The consent panel can open before pointer-up.
              // Consume that release even if the user declined the call.
              if (held.current && event.detail > 0) {
                held.current = false;
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onPointerUpCapture={cancelHold}
            onKeyDownCapture={(e) => {
              if (e.shiftKey && e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                start();
              }
            }}
          >
            {children}
          </span>
        ) : (
          children
        ))}
    </>
  );
}
