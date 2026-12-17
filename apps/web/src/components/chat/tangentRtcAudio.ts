import {
  createVideoShare,
  openRtc,
  type RtcAudio,
  type VideoControls,
  type VideoState,
} from "@t3tools/client-runtime/tangentLive";

export type MicControls = {
  mute(value: boolean): void;
  release(): void;
  readonly video?: VideoControls | undefined;
};

// No audio buffers pass through React, the renderer's network stack or
// Tangent's server. Chromium owns the Opus track and adaptive playout.
export function rtcAudio(
  fail: (reason: string) => void,
  meter: (level: number) => void,
  videoState: "preview" | ((state: VideoState<MediaStream>) => void),
): RtcAudio & MicControls {
  const preview = videoState === "preview";
  const peer = new RTCPeerConnection();
  let video: VideoControls | undefined;
  let sender: RTCRtpTransceiver | undefined;
  const output = new Audio();
  const context = new AudioContext({ latencyHint: "interactive" });
  let track: MediaStreamTrack | undefined;
  let silence: ConstantSourceNode | undefined;
  let released = false,
    muted = false,
    ready = false,
    cleared = false;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  function watch(stream: MediaStream) {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const frame = new Float32Array(analyser.fftSize);
    meterTimer = setInterval(() => {
      analyser.getFloatTimeDomainData(frame);
      let energy = 0;
      for (const n of frame) energy += n * n;
      meter(muted || !ready ? 0 : Math.min(1, 9 * Math.sqrt(energy / frame.length)));
    }, 50);
  }
  peer.ontrack = ({ track: remote }) => {
    if (remote.kind !== "audio" || released) return;
    const stream = new MediaStream([remote]);
    if (preview) watch(stream);
    output.srcObject = stream;
    void output.play().catch(() => {
      if (!released && !cleared) fail("Allow sound for Tangent and try the voice call again.");
    });
  };
  function release() {
    if (released) return;
    released = true;
    video?.close();
    silence?.stop();
    silence?.disconnect();
    track?.stop();
    clearInterval(meterTimer);
  }
  function clear() {
    cleared = true;
    output.pause();
    output.srcObject = null;
  }
  return {
    peer,
    get video() {
      return video;
    },
    release,
    clear,
    mute(value) {
      muted = value;
      if (track) track.enabled = ready && !value && !released;
    },
    async prepare() {
      await context.resume();
      if (released) return;
      let stream: MediaStream;
      if (preview) {
        // An unconnected destination can produce no RTP in Chromium. Clock
        // the preview with zero samples and never request microphone access.
        const destination = context.createMediaStreamDestination();
        silence = context.createConstantSource();
        silence.offset.value = 0;
        silence.connect(destination);
        silence.start();
        stream = destination.stream;
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
      }
      if (released) {
        for (const item of stream.getTracks()) item.stop();
        return;
      }
      track = stream.getAudioTracks()[0];
      if (!track) throw Error("Missing audio input");
      track.enabled = false;
      track.onended = () => {
        if (!released) fail("The microphone disconnected.");
      };
      peer.addTrack(track, stream);
      if (!preview) {
        watch(stream);
        // No camera permission or video frames until a sharing gesture.
        if (
          RTCRtpSender.getCapabilities?.("video")?.codecs.some(
            (c) => c.mimeType.toLowerCase() === "video/h264",
          )
        ) {
          sender = peer.addTransceiver("video", { direction: "sendonly" });
        }
      }
    },
    ready(report) {
      ready = true;
      if (track && !released) track.enabled = !muted;
      if (videoState === "preview" || released) return;
      if (sender?.currentDirection !== "sendonly") return videoState({ phase: "unavailable" });
      const channel = sender.sender;
      video = createVideoShare({
        capture: (source) =>
          source === "screen"
            ? navigator.mediaDevices.getDisplayMedia({
                audio: false,
                video: { frameRate: { ideal: 8, max: 15 } },
              })
            : navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                  facingMode: { ideal: "user" },
                  width: { ideal: 1280 },
                  height: { ideal: 720 },
                  frameRate: { ideal: 15, max: 24 },
                },
              }),
        replace: (stream) => channel.replaceTrack(stream?.getVideoTracks()[0] ?? null),
        change: videoState,
        report,
      });
      videoState({ phase: "off" });
    },
    close() {
      release();
      clear();
      void context.close();
    },
  };
}

export function previewRtc(
  ticket: () => Promise<string>,
  voice: string,
  change: (state: "connecting" | "playing" | "idle" | "error") => void,
) {
  let heard = false,
    done = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  function stop(error = false) {
    if (done) return;
    done = true;
    clearTimeout(limit);
    transport.release?.();
    transport.close();
    change(error ? "error" : "idle");
  }
  const open = openRtc(
    ticket,
    voice,
    (_, fail) =>
      rtcAudio(
        fail,
        (level) => {
          if (!done && !heard && level > 0.02) {
            heard = true;
            change("playing");
          }
        },
        "preview",
      ),
    { preview: true },
  );
  const transport = open(
    (raw) => {
      const { type } = JSON.parse(raw);
      if (type === "session.updated") limit = setTimeout(() => stop(!heard), 7500);
      if (type === "live.closed") stop(!heard);
    },
    () => stop(true),
  );
  change("connecting");
  void transport.start(() => {}).catch(() => stop(true));
  return () => stop();
}
