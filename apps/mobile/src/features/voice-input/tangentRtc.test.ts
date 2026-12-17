import { afterEach, expect, it, vi } from "vite-plus/test";
import { isSharingScreen, phoneAudio, type PhoneVideoState } from "./tangentRtc";
import { isForegroundHandoffActive } from "../../lib/foreground-handoff";

const screen = {
  supported: true,
  prepare: vi.fn(async () => ({ streamId: "display", streamReactTag: "display", tracks: [] })),
  present: vi.fn(async (_id: string) => true),
};

afterEach(() => {
  vi.clearAllMocks();
  screen.supported = true;
});

async function call(negotiated = true) {
  const events = new EventTarget();
  const track = {
    id: "display-track",
    readyState: "live",
    stop: vi.fn(),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  const release = vi.fn();
  class Stream {
    getTracks() {
      return [track];
    }
    getVideoTracks() {
      return [track];
    }
    release = release;
  }
  const mic = { enabled: false, addEventListener: vi.fn() };
  const input = { getAudioTracks: () => [mic], release: vi.fn() };
  const getUserMedia = vi.fn(async ({ audio }: { audio: boolean }) =>
    audio ? input : new Stream(),
  );
  const sender = {
    track: null as typeof track | null,
    replaceTrack: vi.fn(async (value: typeof track | null) => {
      sender.track = value;
    }),
  };
  const getStats = vi.fn(
    async () =>
      new Map([
        ["remote", { type: "inbound-rtp", audioLevel: 0.8 }],
        ["mic", { type: "media-source", audioLevel: 0.2 }],
      ]),
  );
  class Peer {
    addEventListener = vi.fn();
    addTrack = vi.fn(() => ({ getStats }));
    addTransceiver() {
      return { currentDirection: negotiated ? "sendonly" : "inactive", sender };
    }
  }
  const states: PhoneVideoState[] = [];
  const report = vi.fn();
  const rtc = { RTCPeerConnection: Peer, MediaStream: Stream, mediaDevices: { getUserMedia } };
  const audio = phoneAudio(
    { rtc: rtc as unknown as typeof import("react-native-webrtc"), screen },
    vi.fn(),
    (state) => states.push(state),
  );
  await audio.prepare();
  audio.ready(report);
  return {
    audio,
    getStats,
    mic,
    getUserMedia,
    sender,
    release,
    report,
    track,
    state: () => states.at(-1)!,
    systemStop: () => events.dispatchEvent(new Event("ended")),
  };
}

it("meters only the local microphone and stops polling while muted or closed", async () => {
  const c = await call();
  expect(await c.audio.inputLevel()).toBe(0.2);
  c.audio.mute(true);
  expect(await c.audio.inputLevel()).toBe(0);
  c.audio.mute(false);
  c.audio.close();
  expect(await c.audio.inputLevel()).toBe(0);
  expect(c.getStats).toHaveBeenCalledOnce();
});

it("opens voice only, waits for iOS approval, then stops on the system indicator without unmuting", async () => {
  const c = await call();
  expect(c.mic.enabled).toBe(true);
  expect(c.getUserMedia.mock.calls).toEqual([[{ audio: true, video: false }]]);
  expect(screen.prepare).not.toHaveBeenCalled();
  expect(c.audio.canShareScreen).toBe(true);
  const decision = Promise.withResolvers<boolean>();
  screen.present.mockReturnValueOnce(decision.promise);
  c.audio.mute(true);
  const start = c.audio.video!.start("screen");
  await vi.waitFor(() => expect(screen.present).toHaveBeenCalledWith(c.track.id));
  expect(isSharingScreen(c.state())).toBe(false);
  expect(isForegroundHandoffActive()).toBe(true);
  expect(c.sender.replaceTrack).not.toHaveBeenCalled();
  expect(c.report).not.toHaveBeenCalled();
  decision.resolve(true);
  await start;
  expect(isSharingScreen(c.state())).toBe(true);
  expect(isForegroundHandoffActive()).toBe(true);
  expect(c.sender.track).toBe(c.track);
  await c.audio.video!.start("camera");
  expect(c.getUserMedia).toHaveBeenCalledOnce();
  c.systemStop();
  await vi.waitFor(() => expect(c.sender.track).toBeNull());
  expect(isSharingScreen(c.state())).toBe(false);
  expect(c.mic.enabled).toBe(false);
  expect(isForegroundHandoffActive()).toBe(true);
  expect(c.release).toHaveBeenCalledOnce();
  expect(c.report.mock.calls).toEqual([["screen"], [null]]);
  c.audio.close();
});

it("cancels the native picker quietly and keeps camera available on the same call", async () => {
  const c = await call();
  screen.present.mockResolvedValueOnce(false);
  await c.audio.video!.start("screen");
  expect(c.state().phase).toBe("off");
  expect(c.release).toHaveBeenCalledOnce();
  expect(c.report).not.toHaveBeenCalled();
  await c.audio.video!.start("camera");
  expect(c.report.mock.calls).toEqual([["camera"]]);
  expect(isSharingScreen(c.state())).toBe(false);
  expect(screen.present).toHaveBeenCalledOnce();
  c.audio.close();
});

it("releases the pending screen before a late iOS callback if the call ends", async () => {
  const c = await call();
  const decision = Promise.withResolvers<boolean>();
  screen.present.mockReturnValueOnce(decision.promise);
  const start = c.audio.video!.start("screen");
  await vi.waitFor(() => expect(screen.present).toHaveBeenCalledOnce());
  c.audio.close();
  expect(c.release).toHaveBeenCalledOnce();
  decision.resolve(true);
  await start;
  expect(c.report).not.toHaveBeenCalled();
  expect(c.sender.replaceTrack).not.toHaveBeenCalledWith(c.track);
});

it("keeps audio on if iOS declines or fails and never falls back to the camera", async () => {
  const c = await call();
  screen.present.mockRejectedValueOnce(new Error("Screen recording permission"));
  await c.audio.video!.start("screen");
  expect(c.state().phase).toBe("error");
  expect(c.mic.enabled).toBe(true);
  expect(c.getUserMedia).toHaveBeenCalledOnce();
  expect(c.release).toHaveBeenCalledOnce();
  c.audio.close();
});

it("makes the picker unreachable without a supported native build and a negotiated sender", async () => {
  const olderHost = await call(false);
  expect(olderHost.state().phase).toBe("unavailable");
  expect(olderHost.audio.video).toBeUndefined();
  olderHost.audio.close();
  screen.supported = false;
  const olderDevice = await call();
  expect(olderDevice.audio.canShareScreen).toBe(false);
  await olderDevice.audio.video!.start("screen");
  expect(screen.prepare).not.toHaveBeenCalled();
  expect(olderDevice.mic.enabled).toBe(true);
  olderDevice.audio.close();
});

it("defers updates throughout an audio call, including after the camera stops on lock", async () => {
  const c = await call();
  expect(isForegroundHandoffActive()).toBe(true);
  await c.audio.video!.start("camera");
  c.audio.video!.stop();
  expect(c.track.stop).toHaveBeenCalledOnce();
  expect(c.mic.enabled).toBe(true);
  expect(isForegroundHandoffActive()).toBe(true);
  c.audio.close();
  expect(isForegroundHandoffActive()).toBe(false);
});

it("resumes deferred app updates after hangup while sharing", async () => {
  const c = await call();
  await c.audio.video!.start("screen");
  expect(isForegroundHandoffActive()).toBe(true);
  c.audio.close();
  expect(isForegroundHandoffActive()).toBe(false);
  expect(c.release).toHaveBeenCalledOnce();
});
