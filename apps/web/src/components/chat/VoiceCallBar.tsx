/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls use English. */
import { VoicePreview } from "./VoiceVideoPreview";
import { useState, type ReactNode, type RefObject } from "react";
import type { LivePhase, VideoState } from "@t3tools/client-runtime/tangentLive";
import {
  LoaderCircleIcon,
  CameraIcon,
  ScreenShareIcon,
  VideoOffIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  SquareIcon,
  PictureInPicture2Icon,
  XIcon,
} from "lucide-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { MicControls } from "./tangentRtcAudio";

type Props = {
  phase: LivePhase;
  elapsed: number;
  pendingJobs: number;
  standby: boolean;
  muted: boolean;
  onMute: (muted: boolean) => void;
  bars: RefObject<HTMLDivElement | null>;
  mic: RefObject<MicControls | null>;
  video: VideoState<MediaStream>;
  onEnd: () => void;
};

function Control({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors outline-none hover:bg-foreground/10 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground/10"
        >
          {children}
        </button>
      }
    />
  );
}

const secondary = "rounded-lg px-3 py-1.5 text-xs font-medium hover:bg-foreground/5";
function SharingPanel({ video, mic }: Pick<Props, "video" | "mic">) {
  const [hidden, setHidden] = useState<MediaStream | null>(null);
  if (video.phase === "sharing") {
    const camera = video.source === "camera";
    const visible = hidden !== video.stream;
    return (
      <div className="flex flex-wrap items-center gap-1 border-b border-border/70 px-2 py-1">
        {visible && <VoicePreview video={video} hide={setHidden} />}
        <span role="status" className="ms-1 flex items-center gap-2 text-xs font-medium">
          <span className="size-1.5 rounded-full bg-destructive" />
          {camera
            ? "Sharing camera"
            : video.stream.getVideoTracks()[0]?.getSettings().displaySurface === "window"
              ? "Sharing a window"
              : "Sharing screen"}
        </span>
        <div className="ms-auto flex items-center gap-1">
          <Control
            label={visible ? "Hide preview" : "Show preview"}
            pressed={visible}
            onClick={() => setHidden(visible ? video.stream : null)}
          >
            <PictureInPicture2Icon size={15} />
          </Control>
          <button
            type="button"
            onClick={() => mic.current?.video?.stop()}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted"
          >
            <SquareIcon size={9} fill="currentColor" />
            Stop sharing
          </button>
        </div>
      </div>
    );
  }
  if (video.phase === "requesting")
    return (
      <div
        className="flex items-center gap-2 border-b border-border/70 px-3 py-2 text-xs"
        role="status"
      >
        <LoaderCircleIcon size={14} className="motion-safe:animate-spin" />
        {video.source === "camera" ? "Waiting for camera access…" : "Choose a window or screen…"}
        <button
          type="button"
          className={secondary + " ms-auto"}
          onClick={() => mic.current?.video?.stop()}
        >
          Cancel
        </button>
      </div>
    );
  return null;
}

export function VoiceCallBar({
  phase,
  elapsed,
  pendingJobs,
  standby,
  muted,
  onMute,
  video,
  mic,
  bars,
  onEnd,
}: Props) {
  const [dismissed, dismiss] = useState<VideoState<MediaStream> | null>(null);
  const finishing = phase === "finishing";
  const connected = phase === "live" || phase === "working";
  const sharing = video.phase === "sharing" || video.phase === "requesting";
  const label = finishing
    ? "Saving transcript…"
    : phase === "connecting"
      ? "Connecting…"
      : muted
        ? "Muted"
        : standby
          ? "Standby · speak to resume"
          : phase === "listening"
            ? "Listening…"
            : null;
  return (
    <div className="px-2 pt-2" data-voice-panel="">
      <div className="@container overflow-hidden rounded-xl border border-border bg-muted/40">
        {connected && (
          <>
            <SharingPanel video={video} mic={mic} />
            {video !== dismissed && (video.phase === "error" || video.phase === "unavailable") && (
              <div
                role="status"
                className="flex items-center gap-2 border-b border-border/70 px-3 py-1.5 text-xs text-muted-foreground"
              >
                <VideoOffIcon size={15} className="shrink-0" />
                <span className="flex-1">
                  {video.phase === "error"
                    ? video.message
                    : "Video is unavailable on this connection. You can keep talking."}
                </span>
                <Control label="Dismiss" onClick={() => dismiss(video)}>
                  <XIcon size={14} />
                </Control>
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1 p-2 ps-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
            {!connected ? (
              <LoaderCircleIcon size={15} className="motion-safe:animate-spin" />
            ) : (
              <span
                className={
                  muted
                    ? "size-2 rounded-full bg-muted-foreground"
                    : "size-2 rounded-full bg-success"
                }
              />
            )}
            {label ? (
              <span className="text-xs font-medium">{label}</span>
            ) : (
              <span className="sr-only">Voice connected</span>
            )}
            <span
              className="font-mono text-xs text-muted-foreground tabular-nums"
              aria-hidden="true"
            >
              {String(Math.floor(elapsed / 60)).padStart(2, "0")}:
              {String(elapsed % 60).padStart(2, "0")}
            </span>
            {connected && !muted && (
              <div
                ref={bars}
                className="hidden h-6 items-center gap-0.5 text-success @[390px]:flex"
                aria-hidden="true"
              >
                {Array.from({ length: 16 }, (_, i) => (
                  <span
                    key={i}
                    style={{ transform: "scaleY(.14)" }}
                    className="h-5 w-0.5 rounded-full bg-current motion-safe:transition-transform motion-safe:duration-75"
                  />
                ))}
              </div>
            )}
            {phase === "working" && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <LoaderCircleIcon size={13} className="motion-safe:animate-spin" />
                <span className="hidden @[465px]:inline">
                  {pendingJobs > 1 ? pendingJobs + " pending" : "Working…"}
                </span>
              </span>
            )}
          </div>
          <div className="ms-auto flex items-center gap-0.5">
            {connected && !sharing && video.phase !== "unavailable" && (
              <>
                <Control
                  label="Share camera"
                  onClick={() => void mic.current?.video?.start("camera")}
                >
                  <CameraIcon size={16} />
                </Control>
                {typeof navigator.mediaDevices?.getDisplayMedia === "function" && (
                  <Control
                    label="Share window or screen"
                    onClick={() => void mic.current?.video?.start("screen")}
                  >
                    <ScreenShareIcon size={16} />
                  </Control>
                )}
              </>
            )}
            {connected && (
              <Control
                label={muted ? "Unmute microphone" : "Mute microphone"}
                pressed={muted}
                onClick={() => onMute(!muted)}
              >
                {muted ? <MicOffIcon size={16} /> : <MicIcon size={16} />}
              </Control>
            )}
            <button
              type="button"
              className="ms-1 inline-flex h-8 items-center gap-1.5 rounded-full bg-destructive/10 px-3 text-xs font-medium text-destructive-foreground hover:bg-destructive/20 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={finishing ? "Disconnect now" : "Stop live voice"}
              aria-keyshortcuts="Escape"
              onClick={onEnd}
            >
              <PhoneOffIcon size={15} />
              {finishing ? "Skip" : "End"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
