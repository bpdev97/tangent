import { rtcSignaling } from "./tangentRtc.ts";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { liveVoices } from "@t3tools/contracts/tangentVoice";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { readLiveKey } from "./tangentLiveKeys.ts";
import { gptEndpoint, gptSession } from "./tangentGptLive.ts";
import { previewText } from "@t3tools/shared/tangent-gpt-wire";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { SessionStore } from "./auth/SessionStore.ts";
import { ServerConfig } from "./config.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      delta: Schema.optionalKey(Schema.String),
    }),
  ),
);
// Native playback cannot clock a WebRTC preview without an input track.
// The host sends only silence and a fixed prompt. The client can only listen
// or disconnect. No microphone, context, tool, key or session ID crosses here.
const sample = Effect.fnUntraced(function* (client: Socket.Socket, key: string, voice: string) {
  const upstream = yield* Socket.makeWebSocket(gptEndpoint, {
    openTimeout: "8 seconds",
    headers: { Authorization: "Bearer " + key },
  });
  const fromClient = yield* client.reader;
  const toClient = yield* client.writer;
  const reader = yield* upstream.reader;
  const writer = yield* upstream.writer;
  const handle = Effect.gen(function* () {
    const session = gptSession(voice, true);
    yield* writer.write(
      yield* encode({
        type: "session.start",
        event_id: "start",
        session: {
          ...session,
          audio: { ...session.audio, format: { type: "audio/pcm", rate: 24000 } },
        },
      }),
    );
    let ready = false;
    while (true) {
      for (const raw of yield* reader.pull) {
        if (typeof raw !== "string" || raw.length > 2_000_000) return;
        const e = yield* decode(raw);
        if (e?.type === "session.started" && !ready) {
          ready = true;
          yield* writer.write(
            yield* encode({
              type: "session.commentary.append",
              event_id: "preview",
              delegation_id: null,
              content: previewText,
            }),
          );
          const silence = yield* encode({
            type: "session.input_audio.append",
            audio: "A".repeat(6400),
          });
          yield* Effect.gen(function* () {
            for (let i = 0; i < 75; i++) {
              yield* writer.write(silence);
              yield* Effect.sleep("100 millis");
            }
            yield* writer.write('{"type":"session.close"}');
          }).pipe(Effect.forkChild);
        }
        if (
          ready &&
          e?.type === "session.output_audio.delta" &&
          typeof e.delta === "string" &&
          /^[A-Za-z0-9+/]+={0,2}$/.test(e.delta)
        )
          yield* toClient.write(e.delta);
        if (e?.type === "session.closed" || e?.type === "error") return;
      }
    }
  });
  yield* Effect.raceFirst(handle, fromClient.pull).pipe(Effect.timeout("16 seconds"));
});

export const mediaRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const config = yield* ServerConfig;
    const sessions = yield* SessionStore;
    const makeSocket = yield* Socket.WebSocketConstructor;
    const route = (rtc: boolean) =>
      HttpRouter.add(
        "GET",
        rtc ? "/ws/tangent-live-rtc" : "/ws/tangent-live-sample",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const session = yield* auth
            .authenticateWebSocketUpgrade(request, "media")
            .pipe(Effect.result);
          if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
          const scopes = session.success.scopes;
          if (
            !scopes.includes(AuthOrchestrationOperateScope) ||
            !scopes.includes(AuthOrchestrationReadScope)
          )
            return HttpServerResponse.empty({ status: 403 });
          const params = new URL(request.url, "http://localhost").searchParams;
          const voice = params.get("voice") ?? "marin";
          if (params.get("provider") !== "openai" || !liveVoices.includes(voice))
            return HttpServerResponse.empty({ status: 400 });
          const key = yield* readLiveKey(config.baseDir);
          if (!key) return HttpServerResponse.empty({ status: 503 });
          const client = yield* request.upgrade;
          const work = rtc
            ? rtcSignaling(
                client,
                key,
                voice,
                params.get("preview") === "1",
                Object.fromEntries(params),
              ).pipe(Effect.ignore)
            : sample(client, key, voice).pipe(Effect.asVoid, Effect.ignore);
          yield* Effect.raceFirst(
            work.pipe(Effect.provideService(Socket.WebSocketConstructor, makeSocket)),
            sessions.awaitInvalidation(session.success.sessionId),
          ).pipe(Effect.scoped, Effect.ignore);
          return HttpServerResponse.empty();
        }),
      );
    return Layer.merge(route(false), route(true));
  }),
);
export const liveMediaRoute = mediaRoute.pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));
