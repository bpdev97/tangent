/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls use English. */
import { createContext, use, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { GripHorizontalIcon, MinusIcon } from "lucide-react";
import type { VideoState } from "@t3tools/client-runtime/tangentLive";
import {
  stepPreviewMiniPlayerGesture,
  type PreviewMiniPlayerGesture,
} from "../preview/previewMiniPlayerGesture";
import {
  resolvePreviewMiniPlayerFrame,
  PREVIEW_MINI_PLAYER_CORNER_RADIUS,
} from "../preview/previewMiniPlayerLayout";
import { useChatCanvas } from "./ChatCanvasContext";
import type { ChatCanvasPreview } from "./chatCanvasLayout";

type Shared = Extract<VideoState<MediaStream>, { phase: "sharing" }>;
type Source = { video: Shared; hide: (stream: MediaStream) => void };
const key = "tangent-voice-preview";
export const VoicePreviewSlot = createContext<((value: Source | null) => void) | null>(null);

// Stay inside the owning chat, including a pop-out window. Never register
// camera tracks in the browser player store or persist the user's stream.
export function useVoicePreviewLayout(browser: ChatCanvasPreview | null) {
  const [source, register] = useState<Source | null>(null);
  const [placement, move] = useState<Pick<ChatCanvasPreview, "position" | "width">>({
    position: null,
    width: null,
  });
  const settings = source?.video.stream.getVideoTracks()[0]?.getSettings();
  const aspect = Math.max(0.75, Math.min(2.2, (settings?.width || 16) / (settings?.height || 9)));
  const card: ChatCanvasPreview = {
    key,
    ...placement,
    width: placement.width ?? 272,
    source: { width: aspect * 900, height: 900 },
  };
  return {
    register,
    preview: browser ?? (source ? card : null),
    player: source ? <Player {...source} card={card} move={move} /> : null,
  };
}

export function VoicePreview({
  video,
  hide,
}: {
  video: Shared;
  hide: (stream: MediaStream) => void;
}) {
  const register = use(VoicePreviewSlot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attach this call to the canvas for exactly the lifetime of its active preview.
  useLayoutEffect(() => {
    register?.({ video, hide });
    return () => register?.(null);
  }, [register, video, hide]);
  return null;
}

function Player({
  video,
  hide,
  card,
  move,
}: Source & {
  card: ChatCanvasPreview;
  move: (value: Pick<ChatCanvasPreview, "position" | "width">) => void;
}) {
  const canvas = useChatCanvas();
  const gesture = useRef<PreviewMiniPlayerGesture | null>(null);
  const node = useRef<HTMLVideoElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- This is a muted local mirror. Hiding it never releases the shared track.
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    element.srcObject = video.stream;
    return () => {
      element.srcObject = null;
    };
  }, [video.stream]);
  if (!canvas) return null;
  const { container } = canvas;
  // A browser already in this chat keeps its layout. In that case start
  // at the opposite corner and leave the user free to move the preview.
  const frame =
    canvas.previewKey === key && canvas.layout.frame
      ? canvas.layout.frame
      : resolvePreviewMiniPlayerFrame({
          ...card,
          position: card.position ?? { x: 12, y: 12 },
          container,
        });
  const camera = video.source === "camera";
  const surface = video.stream.getVideoTracks()[0]?.getSettings().displaySurface;
  const label = camera
    ? "Camera"
    : surface === "window"
      ? "Window"
      : surface === "browser"
        ? "Tab"
        : "Screen";
  function begin(e: PointerEvent<HTMLElement>, resize = false) {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      pointerX: e.clientX,
      pointerY: e.clientY,
      frame,
      direction: resize ? "northwest" : null,
      source: card.source,
      moved: false,
    };
  }
  return (
    <section
      data-voice-preview=""
      aria-label={label + " shared with OpenAI"}
      className="group absolute z-[49] cursor-grab touch-none overflow-hidden bg-black text-white shadow-2xl/35 ring-1 ring-border/80 select-none active:cursor-grabbing"
      style={{
        top: frame.y,
        left: frame.x,
        width: frame.width,
        height: frame.height,
        borderRadius: PREVIEW_MINI_PLAYER_CORNER_RADIUS,
      }}
      onPointerDown={(e) => begin(e)}
      onPointerMove={(e) => {
        const current = gesture.current;
        if (!current || current.pointerId !== e.pointerId) return;
        const step = stepPreviewMiniPlayerGesture(current, e, container);
        if (step.kind === "ignore") return;
        if (step.kind === "end") {
          gesture.current = null;
          return;
        }
        gesture.current = { ...current, moved: true };
        move(
          step.kind === "resize"
            ? { position: { x: step.frame.x, y: step.frame.y }, width: step.frame.width }
            : { position: step.position, width: current.frame.width },
        );
      }}
      onLostPointerCapture={() => {
        gesture.current = null;
      }}
    >
      <video
        ref={node}
        muted
        playsInline
        autoPlay
        aria-label={camera ? "Camera preview" : "Screen preview"}
        className={"pointer-events-none size-full object-contain" + (camera ? " -scale-x-100" : "")}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/55 to-transparent p-2 pb-5">
        <span className="flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-2xs font-medium backdrop-blur">
          <span className="size-1.5 rounded-full bg-destructive" />
          {label} on
        </span>
        <GripHorizontalIcon
          className="opacity-0 transition-opacity group-hover:opacity-100"
          size={18}
        />
        <button
          type="button"
          className="pointer-events-auto inline-flex size-7 cursor-pointer items-center justify-center rounded-lg bg-black/55 backdrop-blur hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
          aria-label="Hide preview and continue sharing"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => hide(video.stream)}
        >
          <MinusIcon size={14} />
        </button>
      </div>
      <div
        aria-hidden
        className="absolute top-0 left-0 size-3 cursor-nwse-resize touch-none"
        onPointerDown={(e) => begin(e, true)}
      />
    </section>
  );
}
