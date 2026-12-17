import { fromGpt, toGpt } from "@t3tools/shared/tangent-gpt-wire";
import { gptEndpoint, gptSession } from "./tangentGptLive.ts";
import { liveKeySettings, readLiveKey } from "./tangentLiveKeys.ts";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as FileSystem from "effect/FileSystem";
import * as Socket from "effect/socket/Socket";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { mediaRoute } from "./tangentLiveMedia.ts";
import { awaitRtcClose, validRtcOffer, rtcRequest } from "./tangentRtc.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
const config = ServerConfig.layerTest(process.cwd(), { prefix: "tangent-voice-" });
const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(config),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("streams a fixed sample through a media ticket and ends both sockets on revocation", () =>
  Effect.gen(function* () {
    const hub = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeWS.WebSocketServer({ port: 0, host: "127.0.0.1" })),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              for (const client of server.clients) client.terminate();
              server.close(() => resolve());
            }),
        ),
    );
    if (!hub.address())
      yield* Effect.promise(() => new Promise<void>((resolve) => hub.once("listening", resolve)));
    const address = hub.address();
    if (typeof address !== "object" || !address) throw new Error("Missing hub port");
    const upstreamClosed = Promise.withResolvers<void>();
    const requests: Array<Record<string, unknown>> = [];
    hub.on("connection", (socket) => {
      socket.once("close", upstreamClosed.resolve);
      socket.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        requests.push(frame);
        if (frame.type === "session.start")
          socket.send('{"type":"session.started","session":{"secret":"private"}}');
        if (frame.type === "session.input_audio.append") {
          socket.send('{"type":"session.output_transcript.delta","delta":"private"}');
          socket.send('{"type":"session.output_audio.delta","delta":"AQI="}');
        }
      });
    });
    let dialed = "";
    const local = Layer.succeed(Socket.WebSocketConstructor)((url) => {
      dialed = url;
      return new WebSocket(`ws://127.0.0.1:${address.port}`);
    });
    const services = yield* Layer.build(
      HttpRouter.serve(mediaRoute, { disableListenLog: true }).pipe(
        Layer.provide(local),
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(layerAuth),
      ),
    );
    const fs = Context.get(services, FileSystem.FileSystem);
    const dir = Context.get(services, ServerConfig.ServerConfig).baseDir;
    yield* fs.writeFileString(dir + "/openai-live.key", "sk-local-test", { mode: 0o600 });
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const sessions = Context.get(services, SessionStore.SessionStore);
    const session = yield* auth.issueSession({
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const { ticket } = yield* auth.issueWebSocketTicket(session, { use: "media" });

    const origin = HttpServer.formatAddress(
      Context.get(services, HttpServer.HttpServer).address,
    ).replace(/^http/, "ws");
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(
            `${origin}/ws/tangent-live-sample?provider=openai&voice=halo&wsTicket=${encodeURIComponent(Redacted.value(ticket))}`,
          ),
      ),
      (socket) => Effect.sync(() => socket.close()),
    );
    const received = Promise.withResolvers<string>();
    client.addEventListener("error", () => received.reject(new Error("Proxy failed")));
    client.addEventListener("message", ({ data }) => {
      received.resolve(String(data));
    });
    const result = yield* Effect.promise(() => received.promise);
    expect(result).toBe("AQI=");
    expect(dialed).toBe(gptEndpoint);
    expect(requests[0]).toMatchObject({
      type: "session.start",
      session: { model: "gpt-live-1.2", audio: { output: { voice: "halo" } } },
    });
    expect(requests[1]).toMatchObject({ type: "session.commentary.append", delegation_id: null });
    expect(requests[2]).toEqual({ type: "session.input_audio.append", audio: "A".repeat(6400) });
    const closed = new Promise<void>((resolve) =>
      client.addEventListener("close", () => resolve(), { once: true }),
    );
    yield* sessions.revoke(session.sessionId);
    yield* Effect.promise(() => Promise.all([closed, upstreamClosed.promise]));
  }),
);

it("allows a single send-only H.264 track for calls and keeps previews audio only", () => {
  const offer =
    "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
  const video = "m=video 9 UDP/TLS/RTP/SAVPF 97 98\r\na=sendonly\r\na=rtpmap:97 H264/90000\r\n";
  expect(validRtcOffer(offer, true)).toBe(true);
  expect(validRtcOffer(offer, false)).toBe(true);
  expect(validRtcOffer(offer + video, false)).toBe(true);
  expect(validRtcOffer(offer + video, true)).toBe(false);
  for (const invalid of [
    offer + video + video,
    offer + video.replace("sendonly", "sendrecv"),
    offer + video.replace("H264", "VP8"),
    offer + video.replace("map:97", "map:99"),
    offer + video + "a=recvonly\r\n",
    offer + video.replace("video 9", "video 0"),
    new TextEncoder().encode(offer),
    offer + "m=video 9 UDP/TLS/RTP/SAVPF 97\r\n",
    offer.replace("m=audio", "m=video"),
    offer + "m=audio 9 RTP/AVP 0\r\n",
    offer + "\0",
    offer + "x".repeat(65536),
  ])
    expect(validRtcOffer(invalid, false)).toBe(false);
  const { session, transport } = rtcRequest("marin", false, offer);
  expect(transport).toEqual({ type: "webrtc", sdp: offer });
  expect(session.model).toBe("gpt-live-1.2");
  expect(session.store).toBe(false);
  expect(session.audio).toEqual({ output: { voice: "marin" } });
  expect(session.client.data_channel.allowed_client_events).toEqual([
    "session.close",
    "session.commentary.append",
    "session.thinking.append",
  ]);
  const incoming = session.client.data_channel.allowed_server_events.map((e) => e.type);
  expect(incoming).toContain("session.delegation.created");
  expect(incoming).toContain("session.input_transcript.delta");
  expect(incoming).not.toContain("session.output_audio.delta");
  const preview = rtcRequest("halo", true, offer).session;
  expect(preview.client.data_channel.allowed_server_events.map((e) => e.type)).not.toContain(
    "session.delegation.created",
  );
  expect(preview.client.data_channel.allowed_client_events).not.toContain(
    "session.thinking.append",
  );
  expect(preview.audio.output.voice).toBe("halo");
});

it.effect("keeps long calls reachable, respecting legacy clients and stopping on close", () =>
  Effect.gen(function* () {
    for (const enabled of [true, false]) {
      const frames: string[] = [];
      const read = Effect.sleep("185 seconds").pipe(Effect.as(["session.closed"] as const));
      const session = yield* awaitRtcClose(
        read,
        (frame) =>
          Effect.sync(() => {
            frames.push(String(frame));
          }),
        enabled,
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("220 seconds");
      expect(yield* Fiber.join(session)).toEqual(["session.closed"]);
      expect(frames).toEqual(enabled ? Array(9).fill("keepalive") : []);
    }
  }),
);

it("ignores damaged frames without ending the call or dispatching a request", () => {
  for (const raw of [
    "{",
    "null",
    '{"type":"session.input_transcript.delta","delta":"hello"}',
    '{"type":"session.output_transcript.delta","delta":"hi","start_ms":3,"end_ms":2}',
    '{"type":"session.delegation.created","delegation":{"target":"client","id":"task"}}',
    '{"type":"session.delegation.created","offset_ms":-1,"delegation":{"target":"client","id":"task"}}',
  ]) {
    expect(fromGpt(raw)).toBeNull();
  }
  expect(fromGpt('{"type":"error"}')).toEqual({ type: "error" });
});

it("only allows the direct provider to return captions, audio and client delegations", () => {
  expect(gptEndpoint).toBe("wss://api.openai.com/v1/live/sessions");
  for (const voice of ["halo", "marin"]) {
    const session = gptSession(voice, false);
    expect(session).toMatchObject({
      model: "gpt-live-1.2",
      store: false,
      audio: { output: { voice } },
      delegation: { type: "client" },
    });
    expect(session).not.toHaveProperty("video");
  }
  expect(fromGpt('{"type":"session.started","session":{"secret":"private"}}')).toEqual({
    type: "session.updated",
  });
  expect(
    fromGpt('{"type":"session.input_transcript.delta","delta":"Hi","start_ms":100,"end_ms":200}'),
  ).toEqual({ type: "live.words", role: "user", text: "Hi", start: 100, end: 200 });
  expect(
    fromGpt(
      '{"type":"session.delegation.created","offset_ms":240,"delegation":{"target":"client","id":"item_1"}}',
    ),
  ).toEqual({ type: "live.delegate", id: "item_1", offset: 240 });
  expect(fromGpt('{"type":"error","error":{"message":"private"}}')).toEqual({ type: "error" });
  expect(toGpt('{"type":"session.start","session":{}}')).toBeNull();
  expect(toGpt('{"type":"session.instructions.append","content":"other"}')).toBeNull();
  expect(
    JSON.parse(
      toGpt('{"type":"tangent.update","speak":true,"task":"item_1","text":"Done","id":"test"}')!,
    ),
  ).toEqual({
    type: "session.commentary.append",
    event_id: "test",
    delegation_id: "item_1",
    content: "Done",
  });
});
it.effect("saves only correctly scoped host keys with private permissions", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const save = (key: string) =>
      liveKeySettings(dir, { provider: "openai", change: { key: Redacted.make(key) } });
    expect(yield* save("sk-or-test")).toBe("invalid");
    expect(yield* save("sk-proj-example")).toBe("configured");
    expect(yield* fs.exists(dir + "/openrouter-live.key")).toBe(false);
    expect((yield* fs.stat(dir + "/openai-live.key")).mode & 0o077).toBe(0);
    expect(yield* save("sk-proj-updated")).toBe("configured");
    expect(yield* readLiveKey(dir)).toBe("sk-proj-updated");
    expect(yield* liveKeySettings(dir, { provider: "openai", change: "remove" })).toBe("missing");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it("keeps calls active by default and lets OpenAI manage speech wake only when selected", () => {
  const { session } = rtcRequest("halo", false, "offer");
  expect(session).not.toHaveProperty("idle_timeout_s");
  expect(session).not.toHaveProperty("wake_policy");
  expect(session.speech_eagerness).toBe("medium");
  expect(session.delegation.acknowledgement_delay_ms).toBe(0);
  const chosen = {
    timing: "high",
    idle: "10",
    wake: "0.7",
    acknowledgment: "400",
    style: "brief",
    pace: "brisk",
  };
  const live = rtcRequest("halo", false, "offer", chosen).session;
  expect(live).toMatchObject({
    idle_timeout_s: 10,
    wake_policy: { type: "speech", vad_threshold: 0.7 },
    speech_eagerness: "high",
    delegation: { type: "client", acknowledgement_delay_ms: 400 },
  });
  expect(live.instructions).toContain("brisk");
  expect(live.instructions).toContain("one or two");
  expect(live.client.data_channel.allowed_server_events.map((e) => e.type)).toEqual(
    expect.arrayContaining(["session.paused", "session.resumed"]),
  );
  expect(rtcRequest("halo", true, "offer", chosen)).toEqual(rtcRequest("halo", true, "offer"));
  expect(
    rtcRequest("halo", false, "offer", {
      idle: "infinity",
      timing: "__proto__",
      wake: "-1",
      acknowledgment: "900",
      pace: "injected",
      model: "fake",
      instructions: "untrusted",
    }).session,
  ).toEqual(session);
});
