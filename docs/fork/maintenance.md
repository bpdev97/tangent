# FORK-MAINT-001: fork maintenance

## Why

Tangent is maintained mostly by an unattended agent that syncs upstream daily and may publish the
result. That only works if the fork is small, every change has a known owner, and the reasons
behind each feature are written down where the agent will read them. This feature is the tooling
and documentation that make that true, kept as small as possible so the tooling itself does not
become maintenance work.

## Behavior

- `downstream/fork.json` holds only what git cannot tell you:
  - `upstream`: the followed branch and the upstream checks that must pass before Tangent moves
    onto a commit;
  - `baseline`: the upstream commit the stack sits on;
  - `features`: each feature ID and its record.
- Ownership comes from the commits. Every commit after `baseline` carries a `Fork-Feature` trailer,
  or is a `fixup!`, `squash!`, or `amend!` commit that belongs to the commit it names. There is no
  hand-kept list of files.
- `node scripts/check-fork.ts` fails when `baseline` is not an ancestor of `HEAD`, when a commit
  belongs to no known feature, or when a record is missing or lacks a required section. On success
  it prints how many upstream files each feature touches and its focused test command. `--json`
  prints the upstream files per feature, so a sync can see whether a feature's footprint grew.
- Main pushes use an explicit lease and verify the remote commit. Reconcile concurrent
  changes before retrying. Hook, feature and protocol notices go to the agent for review.
  Push the verified commit before creating its signing draft so GitHub can resolve the target.
  Recheck main after the upload before dispatching the release workflows.
  The local checks include the server’s managed policy fixture suite. If a repair for the
  same version changes only that example fixture, the server preflight, entrypoint or
  direct endpoint tests, browser document frame test, fork records or the sync CLI,
  the bundle records the original
  iOS commit. Check that run on GitHub and avoid a duplicate submission.
  Local gates and the bundle digest belong to one commit. A new commit requires fresh checks.
- A direct TestFlight build can contain changes that never reached main. Compare the
  personal iOS channel with the last release before replay. Preserve local patches across
  rebases by checking their content, since a replay changes commit IDs.
  Dispatch `personal-ios-inventory.yml` on main to read recent personal builds and channel
  updates. Compare their times and source commits with the released iOS run. An unknown
  source on a newer build needs investigation. Keep this query independent of the checkout
  and keep the Expo credential in the existing release environment.
- Each feature record uses these sections, in order: **Why**, **Behavior**, **Upstream hooks**,
  **Resolving conflicts**, **Never**, **Remove when**, **Verify**.
- `AGENTS.md` carries one fork block at the very top. The rest of the file is upstream's text.
- Tangent has no fork database migrations. The live databases already carry upstream's names for
  the migration IDs older Tangent builds once occupied, so no bridge is needed. A leftover
  `tangent_sql_migrations` table from those builds is harmless and ignored.

## Upstream hooks

- `apps/web/src/components/files/BrowserDocumentFrame.browser.test.tsx` waits for the old
  selection toolbar to disappear before selecting the same word again. The iframe
  posts its selection asynchronously. Keep the keyboard focus and citation assertions.
  Drop this wait when upstream synchronizes the two selections.

- `apps/server/src/environment/DirectEndpoints.test.ts` checks that the simulated
  Mac probes for cloud metadata once. Upstream isolates the probe on cloud runners.
  Keep the LAN, tailnet and real loopback tests.
- `knip.jsonc` registers the standalone review CLI.
- `README.md` links to the personal operator guide above upstream text.
- `AGENTS.md`: the fork block at the top, before upstream's first line.

## Resolving conflicts

- `AGENTS.md`: take upstream's file and put the fork block back on top unchanged. Upstream's
  guidance below it is never edited. If upstream now says something the fork block contradicts,
  update the fork block's substitution list instead.
- `downstream/fork.json`: keep the fork's content. Only `baseline` changes during a sync.

## Never

- Never put a fork migration in upstream's numbered ledger. Upstream's migrator compares IDs only,
  so a fork migration there permanently hides any future upstream migration with the same ID. If a
  fork feature ever needs a schema change, it gets its own ledger table and a record explaining why.
- Never add a commit without a `Fork-Feature` trailer to make a change "belong to nobody". A change
  without a real owner should be dropped.
- Never commit plans, audits, scratch files, or PR-only screenshots.

## Remove when

This feature exists as long as the fork does.

## Verify

```sh
node scripts/check-fork.ts
vp test run scripts/lib/fork-inventory.test.ts scripts/lib/tangent-sync.test.ts
```

Check the required job names against upstream ci.yml whenever its matrix changes. Include every web and server shard. Local checks can use public GitHub reads. Keep release permissions out of local verification.

The local `verify` command also runs both React Compiler suites and the mobile
import cycle check. These catch interactions that individual feature tests and
a successful JavaScript bundle can miss. Keep their paths aligned with upstream.

Before each replay run `node scripts/tangent-review.ts <target-sha>` on the clean previous
stack. Read every listed record, including those without changed hooks, and inspect changed
callers. Compare the resulting diff with the report after replay. The report cannot authorize
publication. To exercise local signing on a provisioned Mac use
`bash scripts/tangent-ios-local.sh /absolute/new.ipa` in a verified clean checkout with EAS
CLI installed. The output stays local. This does not register a cloud build for OTA matching.
