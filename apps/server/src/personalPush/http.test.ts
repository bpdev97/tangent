import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { personalPushRouteLayer } from "./http.ts";

it.effect("requires relay grants as well as thread access on a shared host", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(personalPushRouteLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provideMerge(EnvironmentAuth.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "personal-push-route-" })),
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NodeHttpServer.layerTest),
        ),
      ),
    );
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);
    const threadOnly = yield* auth.issueSession({
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const relayOnly = yield* auth.issueSession({
      scopes: [AuthRelayReadScope, AuthRelayWriteScope],
    });
    const paired = yield* auth.issueSession({ scopes: AuthStandardClientScopes });
    for (const request of [
      HttpClientRequest.get("/api/personal-push/v1/agent-activity"),
      HttpClientRequest.post("/api/personal-push/v1/devices"),
      HttpClientRequest.post("/api/personal-push/v1/live-activities"),
    ]) {
      const status = (token: string) =>
        client
          .execute(HttpClientRequest.bearerToken(request, token))
          .pipe(Effect.map((response) => response.status));
      expect(yield* status(threadOnly.token)).toBe(403);
      expect(yield* status(relayOnly.token)).toBe(403);
      // A normally paired phone can reach the unconfigured relay.
      expect(yield* status(paired.token)).toBe(503);
    }
  }),
);
