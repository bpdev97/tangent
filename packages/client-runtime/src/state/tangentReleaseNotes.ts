// Tangent(FORK-NOTES-001). Subscribe only from the notes screen. Closing it
// cancels the request and drops the cache, so a late publication can be retried.
import { fetchReleaseNotes } from "@t3tools/shared/releaseNotes";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

export const releaseNotesAtom = Atom.make(
  Effect.tryPromise({ try: fetchReleaseNotes, catch: () => "unavailable" as const }).pipe(
    Effect.timeout("10 seconds"),
  ),
).pipe(Atom.setIdleTTL(0), Atom.withLabel("tangent:release-notes"));

export function releaseNotesLoad(result: Atom.Type<typeof releaseNotesAtom>) {
  if (result.waiting || AsyncResult.isInitial(result)) return { status: "loading" } as const;
  if (AsyncResult.isFailure(result)) return { status: "failed" } as const;
  return { status: "loaded", releases: result.value } as const;
}
