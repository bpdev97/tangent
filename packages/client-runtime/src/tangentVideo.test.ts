import { expect, it, vi } from "vite-plus/test";
import { createVideoShare } from "./tangentVideo.ts";

function fakeVideo() {
  const events = new EventTarget();
  const track = {
    readyState: "live",
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    stop: vi.fn(() => {
      track.readyState = "ended";
    }),
  };
  return {
    getVideoTracks: () => [track],
    getTracks: () => [track],
    release: vi.fn(),
    track,
    end: () => events.dispatchEvent(new Event("ended")),
  };
}

type Stream = ReturnType<typeof fakeVideo>;

function fixture() {
  const capture = vi.fn(async () => fakeVideo());
  const replace = vi.fn<(stream: Stream | null) => Promise<void>>(async () => {});
  const change = vi.fn();
  const report = vi.fn();
  const video = createVideoShare<Stream>({ capture, replace, change, report });
  return { capture, replace, change, report, video };
}

it("does not open hardware until selected, ends on system stop, then reuses the sender", async () => {
  const f = fixture();
  expect(f.capture).not.toHaveBeenCalled();
  await f.video.start("screen");
  const screen = await f.capture.mock.results[0]!.value;
  expect(f.change).toHaveBeenLastCalledWith({ phase: "sharing", source: "screen", stream: screen });
  await f.video.start("camera");
  expect(f.capture).toHaveBeenCalledTimes(1);
  screen.end();
  expect(screen.track.stop).toHaveBeenCalledOnce();
  expect(screen.release).toHaveBeenCalledOnce();
  expect(f.change).toHaveBeenLastCalledWith({ phase: "off" });
  await f.video.start("camera");
  const camera = await f.capture.mock.results[1]!.value;
  screen.end();
  expect(camera.track.stop).not.toHaveBeenCalled();
  expect(f.replace.mock.calls).toEqual([[screen], [null], [camera]]);
  f.video.close();
  f.video.close();
  expect(camera.track.stop).toHaveBeenCalledOnce();
  expect(f.report.mock.calls).toEqual([["screen"], [null], ["camera"]]);
});

it.each(["stop", "close"] as const)(
  "disposes late permission after %s without attaching",
  async (action) => {
    const f = fixture();
    const late = Promise.withResolvers<Stream>();
    f.capture.mockReturnValueOnce(late.promise);
    const sharing = f.video.start("camera");
    f.video[action]();
    await f.video.start("screen");
    const input = fakeVideo();
    late.resolve(input);
    await sharing;
    expect(input.release).toHaveBeenCalledOnce();
    expect(input.track.stop).toHaveBeenCalledOnce();
    expect(f.replace).not.toHaveBeenCalledWith(input);
    expect(f.report.mock.calls).toEqual(action === "stop" ? [["screen"]] : []);
    f.video.close();
  },
);

it("stops hardware while a sender is pending and never announces a stale attachment", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<void>();
  const replacing = Promise.withResolvers<Stream | null>();
  f.replace.mockImplementationOnce((stream) => {
    replacing.resolve(stream);
    return pending.promise;
  });
  const first = f.video.start("camera");
  const input = await replacing.promise;
  f.video.stop();
  expect(input?.track.stop).toHaveBeenCalledOnce();
  const second = f.video.start("screen");
  pending.reject(Error("sender busy"));
  await Promise.all([first, second]);
  expect(f.report.mock.calls).toEqual([["screen"]]);
  expect(f.replace.mock.calls[1]).toEqual([null]);
  expect(f.change).toHaveBeenLastCalledWith(
    expect.objectContaining({ phase: "sharing", source: "screen" }),
  );
  f.video.close();
});

it("recovers from permission denial and an attach failure without leaking device details", async () => {
  const f = fixture();
  f.capture.mockRejectedValueOnce(new DOMException("private detail", "NotAllowedError"));
  await f.video.start("camera");
  expect(f.change).toHaveBeenLastCalledWith({
    phase: "error",
    message: expect.stringContaining("Allow"),
  });
  expect(f.replace).not.toHaveBeenCalled();
  const failed = fakeVideo();
  f.capture.mockResolvedValueOnce(failed);
  f.replace.mockRejectedValueOnce(Error("private detail"));
  await f.video.start("screen");
  expect(failed.track.stop).toHaveBeenCalledOnce();
  expect(f.report).not.toHaveBeenCalled();
  await f.video.start("screen");
  expect(f.report).toHaveBeenCalledWith("screen");
  expect(JSON.stringify(f.change.mock.calls)).not.toContain("private detail");
  f.video.close();
});

it("rejects streams with an extra audio track before attaching", async () => {
  const f = fixture();
  const input = fakeVideo(),
    audio = fakeVideo();
  input.getTracks = () => [input.track, audio.track];
  f.capture.mockResolvedValueOnce(input);
  await f.video.start("screen");
  expect(input.track.stop).toHaveBeenCalledOnce();
  expect(audio.track.stop).toHaveBeenCalledOnce();
  expect(f.replace).not.toHaveBeenCalledWith(input);
  expect(f.report).not.toHaveBeenCalled();
});
