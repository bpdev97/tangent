import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

type Listener = {
  threadId: ThreadId;
  runId: RunId;
  end: Deferred.Deferred<void>;
};

// Only the originating voice client opts in while it waits for its own run.
// Nothing survives cancellation, timeout or completion to affect a later call.
export function makeCallControl() {
  const listeners = new Set<Listener>();
  return {
    wait: <A, E, R>(threadId: ThreadId, runId: RunId, result: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Deferred.make<void>().pipe(
          Effect.map((end) => {
            const listener = { threadId, runId, end };
            listeners.add(listener);
            return listener;
          }),
        ),
        ({ end }) =>
          Effect.raceFirst(
            result,
            Deferred.await(end).pipe(Effect.as({ kind: "endCall" } as const)),
          ),
        (listener) =>
          Effect.sync(() => {
            listeners.delete(listener);
          }),
      ),
    end: Effect.fn("ThreadManagementService.endVoiceCall")(function* (
      threadId: ThreadId,
      runId: RunId,
    ) {
      const matching = [...listeners].filter(
        (entry) => entry.threadId === threadId && entry.runId === runId,
      );
      const [only] = matching;
      if (!only || matching.length !== 1) return false;
      return yield* Deferred.succeed(only.end, undefined);
    }),
  };
}
