/* oxlint-disable t3code/no-untranslated-copy -- Tangent fork copy stays English; see FORK.md. */
/**
 * Tangent(FORK-NOTES-001): the notes for this build and the releases before it,
 * read from GitHub when the dialog opens. See docs/fork/release-notes.md.
 */
import {
  releaseNotesAtom,
  releaseNotesLoad,
} from "@t3tools/client-runtime/state/tangentReleaseNotes";
import { useAtomValue, useAtomRefresh } from "@effect/atom-react";
import {
  hasReleaseNotesFor,
  RELEASE_NOTES_HISTORY_URL,
  selectReleaseNotes,
  type ReleaseNoteEntry,
  type ReleaseUpdate,
} from "@t3tools/shared/releaseNotes";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect } from "react";

import { APP_VERSION } from "../../branding";
import {
  acknowledgeReleaseUpdate,
  closeReleaseNotes,
  releaseNotesStateAtom,
} from "../../lib/releaseNotes";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";

function ReleaseNoteSection(props: {
  readonly release: ReleaseNoteEntry;
  readonly defaultOpen: boolean;
}) {
  const { release } = props;
  return (
    <Collapsible defaultOpen={props.defaultOpen}>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 py-2 text-left">
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
        <span className="font-mono text-sm font-semibold">{release.version}</span>
        {release.isNew ? (
          <Badge variant="info" size="sm">
            New
          </Badge>
        ) : null}
        {release.publishedAt ? (
          <time className="ms-auto text-xs text-muted-foreground" dateTime={release.publishedAt}>
            {new Date(release.publishedAt).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </time>
        ) : null}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="pt-1 pb-3 pl-5.5">
          <ChatMarkdown text={release.body} cwd={undefined} headingLevelOffset={2} />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ReleaseNotesBody(props: { readonly update: ReleaseUpdate | null }) {
  const load = releaseNotesLoad(useAtomValue(releaseNotesAtom));
  const retry = useAtomRefresh(releaseNotesAtom);

  const published = load.status === "loaded" && hasReleaseNotesFor(load.releases, props.update);

  // The update counts as seen once its own notes are on screen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acknowledges only after the fetched notes render.
  useEffect(() => {
    if (published) acknowledgeReleaseUpdate();
  }, [published]);

  if (load.status === "loading") {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Spinner size="sm" />
        Loading release notes
      </div>
    );
  }

  const releases =
    load.status === "loaded"
      ? selectReleaseNotes({
          releases: load.releases,
          currentVersion: APP_VERSION,
          sinceVersion: props.update?.from,
        })
      : [];
  if (load.status === "failed") {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 py-6 text-sm text-muted-foreground"
      >
        Couldn’t load the release notes from GitHub.
        <Button size="sm" variant="outline" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <>
      {props.update && !published ? (
        <p className="text-sm text-muted-foreground">
          The notes for {props.update.to} are not published yet. The update notice stays until they
          are.
        </p>
      ) : releases.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          No release notes are published for this build yet.
        </p>
      ) : null}
      <div className="divide-y divide-border">
        {releases.map((release, index) => (
          <ReleaseNoteSection key={release.version} release={release} defaultOpen={index === 0} />
        ))}
      </div>
    </>
  );
}

export function ReleaseNotesDialog() {
  const state = useAtomValue(releaseNotesStateAtom);

  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) closeReleaseNotes();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>What's new</DialogTitle>
          <DialogDescription>
            {state.update
              ? `Updated from ${state.update.from} to ${state.update.to}`
              : `You are on ${APP_VERSION}`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ReleaseNotesBody update={state.update} />
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            render={
              <a href={RELEASE_NOTES_HISTORY_URL} target="_blank" rel="noreferrer noopener" />
            }
          >
            View on GitHub
            <ExternalLinkIcon />
          </Button>
          <Button onClick={closeReleaseNotes}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
