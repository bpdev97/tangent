import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as S from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Socket from "effect/socket/Socket";
import { gptEndpoint, gptSession } from "./tangentGptLive.ts";

const endpoint = "https://api.openai.com/v1/live/sessions";
const answer = S.decodeUnknownEffect(
  S.Struct({
    session: S.Struct({ id: S.String }),
    transport: S.Struct({ type: S.Literal("webrtc"), sdp: S.String }),
  }),
);

// One audio lane and data channel. A call may reserve one outgoing video
// sender. Previews can never negotiate video, even with a modified client.
export function validRtcOffer(data: unknown, preview: boolean) {
  if (
    typeof data !== "string" ||
    data.length > 65536 ||
    !data.startsWith("v=0\r\n") ||
    data.includes("\0") ||
    /\r(?!\n)/.test(data)
  )
    return false;
  const [, ...sections] = data.split(/^m=/im);
  if (
    !sections.some((m) => m.startsWith("audio ")) ||
    !sections.some((m) => m.startsWith("application "))
  )
    return false;
  if (sections.length === 2) return true;
  if (preview || sections.length !== 3) return false;
  const video = sections.find((m) => m.startsWith("video "));
  if (!video) return false;
  const [header, ...attributes] = video.split(/\r?\n/);
  if (!header || !/^video [1-9]\d* UDP\/TLS\/RTP\/SAVPF( \d+)+$/.test(header)) return false;
  const directions = attributes.filter((a) =>
    /^a=(sendrecv|sendonly|recvonly|inactive)\b/i.test(a),
  );
  const formats = header.split(" ").slice(3);
  return (
    directions.length === 1 &&
    directions[0] === "a=sendonly" &&
    attributes.some((a) => {
      const id = /^a=rtpmap:(\d+) H264\/90000$/i.exec(a)?.[1];
      return id !== undefined && formats.includes(id);
    })
  );
}

export function rtcRequest(voice: string, preview: boolean, sdp: string, tuning?: unknown) {
  const base = gptSession(voice, preview, tuning);
  return {
    session: {
      ...base,
      client: {
        data_channel: {
          allowed_client_events: [
            "session.close",
            "session.commentary.append",
            ...(preview ? [] : ["session.thinking.append"]),
          ],
          allowed_server_events: [
            "session.started",
            "session.closed",
            ...(base.wake_policy ? ["session.paused", "session.resumed"] : []),
            "error",
            "session.input_transcript.delta",
            "session.output_transcript.delta",
            ...(!preview ? ["session.delegation.created"] : []),
          ].map((type) => ({ type })),
        },
      },
    },
    transport: { type: "webrtc", sdp },
  };
}

const create = Effect.fn("Live.rtcOffer")(
  function* (key: string, body: ReturnType<typeof rtcRequest>) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* HttpClient.filterStatusOk(http).execute(
      HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.bearerToken(Redacted.make(key)),
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    );
    const result = yield* answer(yield* response.json);
    if (
      !/^[\w-]{1,256}$/.test(result.session.id) ||
      !result.transport.sdp.startsWith("v=0") ||
      result.transport.sdp.length > 128000
    )
      return yield* Effect.fail("Invalid WebRTC answer");
    return result;
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.timeout("14 seconds"),
);

// On revocation, a lost signaling connection or a failed negotiation, also
// close the provider session from the host. The provider ID stays on the host.
const closeSession = Effect.fnUntraced(
  function* (key: string, id: string) {
    const sideband = yield* Socket.makeWebSocket(gptEndpoint + "/" + id + "/attach", {
      headers: { Authorization: "Bearer " + key },
      openTimeout: "3 seconds",
    });
    const reader = yield* sideband.reader;
    const writer = yield* sideband.writer;
    yield* writer.write('{"type":"session.close"}');
    while (true) {
      for (const raw of yield* reader.pull)
        if (typeof raw === "string" && raw.includes('"session.closed"')) return;
    }
  },
  Effect.scoped,
  Effect.timeout("4 seconds"),
  Effect.ignore(),
);

// Media bypasses the host. Keep its revocable signaling socket alive across idle
// proxy timeouts without sending any traffic to OpenAI or waking a paused call.
export function awaitRtcClose(
  pull: Socket.Reader["pull"],
  write: Socket.Writer["write"],
  keepAlive: boolean,
) {
  if (!keepAlive) return pull;
  return Effect.raceFirst(
    pull,
    Effect.sleep("20 seconds").pipe(
      Effect.andThen(() => write("keepalive")),
      Effect.forever,
    ),
  );
}

export const rtcSignaling = Effect.fnUntraced(function* (
  client: Socket.Socket,
  key: string,
  voice: string,
  preview: boolean,
  tuning?: Readonly<Record<string, string>>,
) {
  const reader = yield* client.reader;
  const writer = yield* client.writer;
  const initial = yield* reader.pull.pipe(Effect.timeout("12 seconds"));
  const offer = initial[0];
  if (initial.length !== 1 || typeof offer !== "string" || !validRtcOffer(offer, preview)) return;
  let closed = false;
  const result = yield* Effect.acquireRelease(
    create(key, rtcRequest(voice, preview, offer, tuning)),
    ({ session }) => (closed ? Effect.void : closeSession(key, session.id)),
  );
  // No session secrets, metadata, transcripts or provider errors on this socket.
  yield* writer.write(result.transport.sdp);
  // Older clients treat a second frame as a second SDP answer.
  const done = yield* awaitRtcClose(reader.pull, writer.write, tuning?.keepalive === "1");
  closed = done.length === 1 && done[0] === "session.closed";
}, Effect.timeout("30 minutes"));
