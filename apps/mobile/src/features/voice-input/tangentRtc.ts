import {
  createVideoShare,
  type RtcAudio,
  type VideoControls,
  type VideoState,
} from "@t3tools/client-runtime/tangentLive";
import type {
  MediaStream,
  MediaStreamTrack,
  RTCRtpSender,
  RTCRtpTransceiver,
} from "react-native-webrtc";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";

export type PhoneVideoState = VideoState<MediaStream>;
type ScreenPicker = {
  readonly supported: boolean;
  prepare(): Promise<Extract<ConstructorParameters<typeof MediaStream>[0], { streamId: string }>>;
  present(trackId: string): Promise<boolean>;
};

export function isSharingScreen(state: PhoneVideoState) {
  return state.phase === "sharing" && state.source === "screen";
}

export type PhoneAudio = RtcAudio & {
  readonly canShareScreen: boolean;
  readonly video?: VideoControls | undefined;
  mute(muted: boolean): void;
  inputLevel(): Promise<number>;
};

// Keep the native module out of Android and old clients. A missing module
// cannot turn a requested direct call into a call through a different host.
export function phoneRtc() {
  const { NativeModules, Platform } = require("react-native") as typeof import("react-native");
  if (Platform.OS !== "ios" || !NativeModules.WebRTCModule) return null;
  return {
    rtc: require("react-native-webrtc") as typeof import("react-native-webrtc"),
    screen: NativeModules.TangentScreen as ScreenPicker | undefined,
  };
}

export const cameraConstraints = (front: boolean) => ({
  facingMode: front ? "user" : "environment",
  width: 1280,
  height: 720,
  frameRate: 15,
});

export function phoneAudio(
  { rtc, screen }: NonNullable<ReturnType<typeof phoneRtc>>,
  fail: (message: string) => void,
  change: (state: PhoneVideoState) => void,
): PhoneAudio {
  const peer = new rtc.RTCPeerConnection({ iceServers: [] });
  let mic: MediaStream | undefined;
  let inputSender: RTCRtpSender | undefined;
  let output: MediaStreamTrack | undefined;
  let video: VideoControls | undefined;
  let channel: RTCRtpTransceiver | undefined;
  let released = false;
  let ready = false;
  let muted = false;
  let endHandoff: (() => void) | undefined;
  function resumeUpdates() {
    endHandoff?.();
    endHandoff = undefined;
  }
  peer.addEventListener("track", ({ track }) => {
    if (track?.kind !== "audio") return;
    output = track;
    // Native WebRTC renders the remote track without an audio element.
    if (released) output.enabled = false;
  });

  function release() {
    if (released) return;
    released = true;
    video?.close();
    resumeUpdates();
    mic?.release();
  }
  function mute(value: boolean) {
    muted = value;
    const audio = mic?.getAudioTracks()[0];
    if (audio && !released) audio.enabled = ready && !muted;
  }
  function clear() {
    if (output) output.enabled = false;
  }
  return {
    peer,
    release,
    clear,
    mute,
    async inputLevel() {
      if (!inputSender || !ready || muted || released) return 0;
      const reports: ReadonlyMap<string, { type: string; audioLevel?: number }> =
        await inputSender.getStats();
      for (const { type, audioLevel } of reports.values()) {
        if (
          type === "media-source" &&
          typeof audioLevel === "number" &&
          Number.isFinite(audioLevel)
        )
          return Math.max(0, Math.min(1, audioLevel));
      }
      return 0;
    },
    canShareScreen: screen?.supported === true,
    get video() {
      return video;
    },
    async prepare() {
      const input = await rtc.mediaDevices.getUserMedia({ audio: true, video: false });
      if (released) return input.release();
      mic = input;
      const audio = input.getAudioTracks()[0];
      if (!audio) throw Error("Missing microphone");
      audio.enabled = false;
      audio.addEventListener("ended", () => {
        if (!released) fail("The microphone disconnected.");
      });
      inputSender = peer.addTrack(audio, input);
      channel = peer.addTransceiver("video", { direction: "sendonly" });
    },
    ready(report) {
      if (released) return;
      // An OTA restart on device lock would tear down the WebRTC audio session.
      endHandoff ??= beginForegroundHandoff();
      ready = true;
      mute(muted);
      if (channel?.currentDirection !== "sendonly") return change({ phase: "unavailable" });
      const sender = channel.sender;
      video = createVideoShare<MediaStream>({
        async capture(source) {
          if (source === "screen") {
            if (!screen?.supported) throw new Error("Missing iOS screen picker");
            return new rtc.MediaStream(await screen.prepare());
          }
          return rtc.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints(false) });
        },
        async confirm(source, stream) {
          if (source === "camera") return true;
          const track = stream.getVideoTracks()[0];
          return track && screen?.supported ? screen.present(track.id) : false;
        },
        async replace(stream) {
          const track = stream?.getVideoTracks()[0] ?? null;
          await sender.replaceTrack(track);
          // The iOS binding can resolve a failed replace without changing its track.
          if (track && sender.track !== track) throw new Error("Video not attached");
        },
        report,
        change,
      });
      change({ phase: "off" });
    },
    close() {
      release();
      clear();
    },
  };
}
