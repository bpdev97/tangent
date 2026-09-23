import type { ClientActivityLease } from "@t3tools/contracts/background";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PersonalPushRelay from "./PersonalPushRelayClient.ts";

// Tangent(FORK-PUSH-001): the personal relay is a second agent-activity sink,
// independent of the managed T3 Connect relay. AgentAwarenessRelay hands every
// activity-relevant thread to `publishThread`; this sink projects, dedupes, and
// publishes on its own queue so a slow relay never delays the managed one.

const DETAIL_MAX_LENGTH = 160;
const REDACTED_FAILURE_DETAIL = "The agent run failed.";
const TOMBSTONE_CONFIRMATION_MS = 5_000;
const COMPLETION_HOLD_MS = 10_000;

export class PersonalAgentActivitySink extends Context.Service<
  PersonalAgentActivitySink,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/personalPush/PersonalAgentActivitySink") {}

/** Queues a personal publish when the sink is in context. Never fails or waits on the relay. */
export const publishThread = (threadId: ThreadId): Effect.Effect<void> =>
  Effect.serviceOption(PersonalAgentActivitySink).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (sink) => sink.publishThread(threadId),
      }),
    ),
  );

export function sanitizeState(
  state: RelayAgentActivityState | null,
): RelayAgentActivityState | null {
  if (state === null) return null;
  const { detail: _detail, ...rest } = state;
  const detail = (state.phase === "failed" ? REDACTED_FAILURE_DETAIL : state.detail)
    ?.trim()
    .slice(0, DETAIL_MAX_LENGTH)
    .trim();
  return detail ? { ...rest, detail } : rest;
}

export function publishIdentity(state: RelayAgentActivityState | null): string {
  if (state === null) return "null";
  const { updatedAt: _updatedAt, ...meaningful } = state;
  return JSON.stringify(meaningful);
}

/**
 * How long a state must hold before it is published; 0 publishes at once. Tombstones can be
 * transient while projections settle, and "Done" is held longer because a self-waking agent is often
 * working again within seconds. Approvals, input requests, and failures are never held.
 */
export function confirmationDelayMs(
  state: RelayAgentActivityState | null,
  previousIdentity: string | undefined,
): number {
  if (state === null) {
    return previousIdentity === publishIdentity(null) ? 0 : TOMBSTONE_CONFIRMATION_MS;
  }
  return state.phase === "completed" ? COMPLETION_HOLD_MS : 0;
}

const TOMBSTONE_HOLD_KEY = "tombstone";

/**
 * Names what a held publish waits on. A completion is keyed by its run: a thread can finish a second
 * run before its first hold is revisited, and that "Done" must wait its own delay. A rename keeps
 * the key and so its deadline.
 */
function holdKey(
  phase: RelayAgentActivityState["phase"],
  thread: Pick<OrchestrationV2ThreadShell, "latestRunId" | "latestRunCompletedAt">,
): string {
  const completedAt =
    thread.latestRunCompletedAt == null ? "" : DateTime.toEpochMillis(thread.latestRunCompletedAt);
  return `${phase}:${thread.latestRunId ?? ""}:${completedAt}`;
}

/**
 * When a desktop or web client last reported the user interacting, from the
 * leases the background policy currently holds. Clients report a boolean
 * covering their last 45 seconds, so the result trails the real interaction
 * by up to about a minute.
 */
export function latestDesktopInteractionMs(
  leases: ReadonlyArray<
    Pick<ClientActivityLease, "clientKind" | "recentlyInteracted" | "updatedAt">
  >,
): number | null {
  let latest: number | null = null;
  for (const lease of leases) {
    if (lease.clientKind !== "web" && lease.clientKind !== "desktop-renderer") continue;
    if (!lease.recentlyInteracted) continue;
    const updatedAtMs = DateTime.toEpochMillis(lease.updatedAt);
    if (latest === null || updatedAtMs > latest) latest = updatedAtMs;
  }
  return latest;
}

/**
 * Whether a publication should update the Live Activity without alerting the
 * phone: the user was at the desktop within the configured window and the
 * thread only finished or failed. Requests that block the agent always alert.
 */
function isQuietedByDesktopActivity(input: {
  readonly phase: RelayAgentActivityState["phase"] | undefined;
  readonly quietMinutes: number;
  readonly lastDesktopInteractionMs: number | null;
  readonly nowMs: number;
}): boolean {
  if (input.phase !== "completed" && input.phase !== "failed") return false;
  if (input.quietMinutes <= 0 || input.lastDesktopInteractionMs === null) return false;
  return input.nowMs - input.lastDesktopInteractionMs <= input.quietMinutes * 60_000;
}

export const makeWithReaders = Effect.fn("PersonalAgentActivitySink.makeWithReaders")(function* ({
  serverEnvironment,
  threads,
  projects,
  backgroundPolicy,
}: {
  serverEnvironment: Pick<
    Context.Service.Shape<typeof ServerEnvironment.ServerEnvironment>,
    "getEnvironmentId"
  >;
  threads: Pick<
    Context.Service.Shape<typeof ThreadManagement.ThreadManagementService>,
    "getThreadShell"
  >;
  projects: Pick<Context.Service.Shape<typeof ProjectService.ProjectService>, "getById">;
  backgroundPolicy: Pick<
    Context.Service.Shape<typeof BackgroundPolicy.BackgroundPolicy>,
    "snapshot"
  >;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Effect.scope;

  const published = new Map<ThreadId, string>();
  type Pending = { readonly key: string; readonly failures: number; ready: boolean };
  const confirmations = new Map<ThreadId, Pending>();
  const retries = new Map<ThreadId, Pending>();
  // Leases only say whether a client is interacting now, so the last report is remembered for the
  // quiet window. Best effort: a report lost to a disconnect costs an extra "Done", never a silenced
  // approval, which does not justify a hook in upstream's report path.
  let lastDesktopInteractionMs: number | null = null;
  // Leases outlive this sampling interval, so a periodic read sees every report.
  const rememberDesktopInteraction = Effect.map(backgroundPolicy.snapshot, (snapshot) => {
    const latest = latestDesktopInteractionMs(snapshot.leases);
    if (
      latest !== null &&
      (lastDesktopInteractionMs === null || lastDesktopInteractionMs < latest)
    ) {
      lastDesktopInteractionMs = latest;
    }
  });
  yield* rememberDesktopInteraction.pipe(
    Effect.repeat(Schedule.spaced("15 seconds")),
    Effect.forkIn(scope),
  );
  let publishedRelayUrl: string | null = null;
  const queued = new Set<ThreadId>();

  const readState = Effect.fnUntraced(function* (threadId: ThreadId) {
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.archivedAt !== null) {
      return { environmentId, state: null, holdKey: TOMBSTONE_HOLD_KEY };
    }
    const project = yield* projects.getById(shell.projectId);
    if (Option.isNone(project)) return { environmentId, state: null, holdKey: TOMBSTONE_HOLD_KEY };
    const state = projectThreadAwarenessV2({
      environmentId,
      project: project.value,
      thread: shell,
    });
    return {
      environmentId,
      state: sanitizeState(state),
      holdKey: state === null ? TOMBSTONE_HOLD_KEY : holdKey(state.phase, shell),
    };
  });

  let enqueue: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;

  // Let the timer release its own gate. Rechecking the wall clock on wake can
  // lose a notification if the timer fires a fraction of a millisecond early.
  const schedule = (
    queue: Map<ThreadId, Pending>,
    threadId: ThreadId,
    key: string,
    delayMs: number,
    failures = 0,
  ) => {
    const timer = { key, failures, ready: false };
    queue.set(threadId, timer);
    return Effect.sleep(delayMs).pipe(
      Effect.andThen(() => {
        if (queue.get(threadId) !== timer) return Effect.void;
        timer.ready = true;
        return enqueue(threadId);
      }),
      Effect.forkIn(scope),
    );
  };

  const process = Effect.fnUntraced(function* (threadId: ThreadId) {
    const client = yield* PersonalPushRelay.makeFromRuntime(config, settings);
    if (!client.configured) {
      published.clear();
      confirmations.clear();
      retries.clear();
      publishedRelayUrl = null;
      return;
    }
    if (client.relayUrl !== publishedRelayUrl) {
      published.clear();
      confirmations.clear();
      retries.clear();
      publishedRelayUrl = client.relayUrl;
    }

    const { environmentId, state, holdKey: key } = yield* readState(threadId);
    const identity = publishIdentity(state);
    const previous = published.get(threadId);
    if (retries.get(threadId)?.key !== identity) retries.delete(threadId);
    if (previous === identity) {
      confirmations.delete(threadId);
      return;
    }
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const retry = retries.get(threadId);
    if (retry && !retry.ready) return;
    const delayMs = confirmationDelayMs(state, previous);
    if (delayMs > 0) {
      const pending = confirmations.get(threadId);
      if (pending === undefined || pending.key !== key) {
        yield* schedule(confirmations, threadId, key, delayMs);
        return;
      }
      if (!pending.ready) return;
    } else {
      confirmations.delete(threadId);
    }

    const quietMinutes = yield* settings.getSettings.pipe(
      Effect.map((current) => current.personalPushRelay.quietAfterDesktopActivityMinutes),
      Effect.orElseSucceed(() => 0),
    );
    yield* rememberDesktopInteraction;
    const silent = isQuietedByDesktopActivity({
      phase: state?.phase,
      quietMinutes,
      lastDesktopInteractionMs,
      nowMs,
    });
    const result = yield* client
      .publish({ environmentId, threadId, state, ...(silent ? { silent } : {}) })
      .pipe(Effect.result);
    if (result._tag === "Failure") {
      // Never sleep in the shared worker or retry a stale payload. A newer phase
      // supersedes this timer and is eligible to publish immediately.
      const failures = (retry?.failures ?? 0) + 1;
      const { status } = result.failure;
      const transient = status === null || status === 408 || status === 429 || status >= 500;
      const waiting =
        state?.phase === "waiting_for_approval" || state?.phase === "waiting_for_input";
      if (transient && (failures <= 4 || waiting)) {
        const delay = Math.min(60, 2 ** (failures - 1)) * 1000;
        yield* schedule(retries, threadId, identity, delay, failures);
      } else {
        retries.delete(threadId);
        confirmations.delete(threadId);
      }
      return yield* result.failure;
    }
    retries.delete(threadId);
    confirmations.delete(threadId);
    published.set(threadId, identity);
    yield* Effect.logDebug("personal agent activity published", {
      threadId,
      statePhase: state?.phase ?? null,
      silent,
    });
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    Effect.sync(() => queued.delete(threadId)).pipe(
      Effect.andThen(process(threadId)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("personal agent activity publish failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  );

  enqueue = (threadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      queued.add(threadId);
      return worker.enqueue(threadId);
    }).pipe(Effect.uninterruptible);

  return PersonalAgentActivitySink.of({ publishThread: enqueue, drain: worker.drain });
});

const make = Effect.gen(function* () {
  return yield* makeWithReaders({
    serverEnvironment: yield* ServerEnvironment.ServerEnvironment,
    threads: yield* ThreadManagement.ThreadManagementService,
    projects: yield* ProjectService.ProjectService,
    backgroundPolicy: yield* BackgroundPolicy.BackgroundPolicy,
  });
});
export const layer = Layer.effect(PersonalAgentActivitySink, make);
