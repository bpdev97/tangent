import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { resolveLiveTuning } from "@t3tools/contracts/tangentVoice";
import { openRtc, type RtcAudio } from "./tangentRtc.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture(preview = false) {
  let socket!: Signaling;
  class Signaling {
    static OPEN = 1;
    readonly url: URL;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    onclose?: () => void;
    constructor(url: string) {
      socket = this;
      this.url = new URL(url);
    }
    sent: string[] = [];
    send(text: string) {
      this.sent.push(text);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  vi.stubGlobal("WebSocket", Signaling);
  const data: string[] = [];
  const channel = {
    bufferedAmount: 0,
    readyState: "open",
    send: (s: string) => data.push(s),
    close: vi.fn(),
    onmessage: undefined as ((e: { data: unknown }) => void) | undefined,
    addEventListener(type: string, listener: (event: { data: unknown }) => void) {
      if (type === "message") this.onmessage = listener;
    },
  };
  const peer = {
    iceGatheringState: "complete",
    createDataChannel: vi.fn(() => channel),
    createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=0\r\nm=audio 9" })),
    setLocalDescription: vi.fn(async () => {}),
    localDescription: { sdp: "v=0\r\nm=audio 9" },
    setRemoteDescription: vi.fn(async () => {}),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    close: vi.fn(),
  };
  const media = {
    peer: peer as unknown as RtcAudio["peer"],
    prepare: vi.fn(async () => {}),
    ready: vi.fn(),
    release: vi.fn(),
    clear: vi.fn(),
    close: vi.fn(),
  };
  const ticket = vi.fn(async () => "wss://host.invalid/ws/speech?wsTicket=fake");
  const received: unknown[] = [];
  const fail = vi.fn();
  const standby = vi.fn();
  const live = openRtc(ticket, "marin", () => media, {
    preview,
    tuning: resolveLiveTuning({ idle: "10", timing: "high" }),
    onStandby: standby,
  })((raw) => received.push(JSON.parse(raw)), fail);
  const emit = (v: object) => channel.onmessage?.({ data: JSON.stringify(v) });
  return { standby, live, media, peer, ticket, data, received, fail, emit, socket: () => socket };
}

it("signals one audio offer, starts capture on permission and drains only final speech", async () => {
  const r = fixture();
  await r.live.start(() => {});
  const ws = r.socket();
  expect(ws.url.pathname).toBe("/ws/tangent-live-rtc");
  expect(ws.url.searchParams.get("wsTicket")).toBe("fake");
  expect(ws.url.searchParams.get("provider")).toBe("openai");
  expect(ws.url.searchParams.get("voice")).toBe("marin");
  expect(ws.url.searchParams.get("keepalive")).toBe("1");
  ws.onopen?.();
  expect(ws.sent).toEqual([r.peer.localDescription.sdp]);
  ws.onmessage?.({ data: "v=0\r\nanswer" });
  expect(r.peer.setRemoteDescription).toHaveBeenCalledWith({
    type: "answer",
    sdp: "v=0\r\nanswer",
  });
  expect(r.media.ready).not.toHaveBeenCalled();
  expect(r.peer.createDataChannel).toHaveBeenCalledWith("oai-events");
  r.emit({ type: "session.started" });
  r.emit({ type: "session.started" });
  expect(r.media.ready).toHaveBeenCalledTimes(1);
  expect(ws.url.searchParams.get("timing")).toBe("high");
  expect(ws.url.searchParams.get("idle")).toBe("10");
  r.emit({ type: "session.paused" });
  for (let i = 0; i < 12; i++) ws.onmessage?.({ data: "keepalive" });
  expect(r.peer.setRemoteDescription).toHaveBeenCalledTimes(1);
  expect(r.fail).not.toHaveBeenCalled();
  r.emit({ type: "session.delegation.created", delegation: { target: "client" } });
  r.emit({ type: "session.input_transcript.delta", delta: "oops" });
  expect(r.received).toEqual([{ type: "session.updated" }]);
  r.emit({ type: "session.resumed" });
  expect(r.standby.mock.calls).toEqual([[true], [false]]);
  r.live.send('{"type":"input_audio_buffer.append","audio":"AQID"}');
  r.live.send('{"type":"session.start"}');
  expect(r.data).toEqual([]);
  r.live.send('{"type":"tangent.update","id":"task1","task":null,"text":"Hello","speak":true}');
  expect(JSON.parse(r.data[0]!)).toMatchObject({
    type: "session.commentary.append",
    content: "Hello",
  });
  r.live.release?.();
  r.live.end?.();
  r.live.end?.();
  expect(r.media.release).toHaveBeenCalledTimes(1);
  expect(r.data.slice(1)).toEqual(['{"type":"session.close"}']);
  r.emit({
    type: "session.delegation.created",
    offset_ms: 15,
    delegation: { target: "client", id: "job" },
  });
  r.emit({ type: "error", error: { code: "context_injection_incomplete" } });
  r.emit({ type: "session.input_transcript.delta", delta: "Last", start_ms: 1, end_ms: 18 });
  r.emit({ type: "session.closed" });
  expect(r.received).toEqual([
    { type: "session.updated" },
    { type: "live.words", role: "user", text: "Last", start: 1, end: 18 },
    { type: "live.closed" },
  ]);
  expect(ws.sent).toEqual([r.peer.localDescription.sdp, "session.closed"]);
  expect(r.fail).not.toHaveBeenCalled();
  expect(r.media.close).toHaveBeenCalledTimes(1);
  expect(r.peer.close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("preview transmits a fixed sample and never forwards a delegation", async () => {
  const r = fixture(true);
  await r.live.start(() => {});
  expect(r.socket().url.searchParams.get("preview")).toBe("1");
  expect(r.socket().url.searchParams.has("keepalive")).toBe(false);
  expect(r.socket().url.searchParams.has("idle")).toBe(false);
  r.emit({ type: "session.started" });
  expect(JSON.parse(r.data[0]!)).toMatchObject({
    type: "session.commentary.append",
    event_id: "preview",
  });
  r.emit({
    type: "session.delegation.created",
    offset_ms: 1,
    delegation: { target: "client", id: "job" },
  });
  expect(r.received).toEqual([{ type: "session.updated" }]);
  r.live.close();
  expect(r.media.release).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2600);
  expect(r.peer.close).toHaveBeenCalledOnce();
  expect(r.socket().readyState).toBe(3);
  expect(r.fail).not.toHaveBeenCalled();
});

it("cancels before requesting a ticket and tears down on a lost host connection", async () => {
  const x = fixture();
  const pending = x.live.start(() => {});
  x.live.close();
  await pending;
  expect(x.ticket).not.toHaveBeenCalled();
  expect(x.media.release).toHaveBeenCalledOnce();
  const y = fixture();
  await y.live.start(() => {});
  y.emit({ type: "session.started" });
  y.socket().close();
  expect(y.fail).toHaveBeenCalledOnce();
  expect(y.media.release).toHaveBeenCalledOnce();
  expect(y.peer.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
