/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls use English. */
export type VideoSource = "camera" | "screen";
export type VideoState<Stream> =
  | { phase: "off" }
  | { phase: "unavailable" }
  | { phase: "requesting"; source: VideoSource }
  | { phase: "sharing"; source: VideoSource; stream: Stream }
  | { phase: "error"; message: string };

export interface VideoControls {
  start(source: VideoSource): Promise<void>;
  stop(): void;
  close(): void;
}

interface VideoStream {
  getTracks(): readonly { stop(): void }[];
  getVideoTracks(): readonly {
    readonly readyState: string;
    addEventListener(type: "ended", callback: () => void): void;
    removeEventListener(type: "ended", callback: () => void): void;
  }[];
  release?(): void;
}

function captureError(error: unknown, source: VideoSource) {
  const name = error instanceof Error ? error.name : "";
  if (source === "screen")
    return "Screen sharing didn’t start. Check screen recording access and try again.";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera access is off. Allow it in settings and try again.";
  if (name === "NotFoundError") return "No camera found. Connect a camera and try again.";
  return "Camera unavailable. Close any other app using it and try again.";
}

// Capture is always user-initiated. The picker cannot be aborted on every
// platform, so invalidate its result and release any late tracks immediately.
// Serialize sender updates, never hardware release, across fast stop/start.
export function createVideoShare<Stream extends VideoStream>(options: {
  capture(source: VideoSource): Promise<Stream>;
  // Some native pickers need a registered track. Own it before presenting so
  // stop/close can tear it down while the system is still awaiting consent.
  confirm?(source: VideoSource, stream: Stream): Promise<boolean>;
  replace(stream: Stream | null): Promise<void>;
  change(state: VideoState<Stream>): void;
  report(source: VideoSource | null): void;
}): VideoControls {
  let closed = false;
  type Request = { stream?: Stream; shared: boolean };
  let current: Request | undefined;
  let sender = Promise.resolve();
  function dispose(stream: Stream) {
    stream.getVideoTracks()[0]?.removeEventListener("ended", stop);
    for (const track of stream.getTracks()) track.stop();
    stream.release?.();
  }
  function stop() {
    const active = current;
    current = undefined;
    if (!active) return;
    if (active.stream) {
      dispose(active.stream);
      sender = sender
        .catch(() => {})
        .then(() => options.replace(null))
        .catch(() => {});
    }
    if (closed) return;
    if (active.shared) options.report(null);
    options.change({ phase: "off" });
  }
  return {
    async start(source) {
      if (closed || current) return;
      const request: Request = { shared: false };
      current = request;
      options.change({ phase: "requesting", source });
      try {
        // Call the system picker within the original user gesture.
        const stream = await options.capture(source);
        if (request !== current) return dispose(stream);
        request.stream = stream;
        const track = stream.getVideoTracks()[0];
        if (!track || track.readyState !== "live" || stream.getTracks().length !== 1)
          throw Error("Expected one live video track");
        track.addEventListener("ended", stop);
        if (options.confirm) {
          const approved = await options.confirm(source, stream);
          if (request !== current) return;
          if (!approved || track.readyState !== "live") return stop();
        }
        sender = sender.then(async () => {
          if (request === current) await options.replace(stream);
        });
        await sender;
        if (request !== current) return;
        if (track.readyState !== "live") return stop();
        request.shared = true;
        options.change({ phase: "sharing", source, stream });
        options.report(source);
      } catch (error) {
        if (request !== current) return;
        stop();
        options.change({ phase: "error", message: captureError(error, source) });
      }
    },
    stop,
    close() {
      closed = true;
      stop();
    },
  };
}
