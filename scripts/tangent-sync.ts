// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-fetch -- Sync bootstrap runs git, gh, and a server smoke check without an Effect runtime.
/**
 * The mechanical half of the `tangent-sync` skill. Subcommands (status, rebase, continue, gates,
 * startup, decide, notes, publish) are safe to repeat; state lives in `<git common dir>/tangent-sync/`
 * so it stays out of the working tree. See `.agents/skills/tangent-sync/SKILL.md`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliArchivePlatformKey,
  parseChecksums,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { PERSONAL_DISTRIBUTION } from "../downstream/config.ts";
import {
  checkRunsState,
  type Footprint,
  nextPatchVersion,
  parseProtocolVersion,
  reviewChanges,
  releaseNoteEntries,
  type SyncSnapshot,
} from "./lib/tangent-sync.ts";

interface Manifest {
  upstream: {
    repository: string;
    branch: string;
    requiredChecks: string[];
  };
  baseline: string;
  features: Record<string, string>;
}

interface SyncState {
  branch: string;
  originBefore: string | null;
  baselineBefore: string;
  newBase: string;
  before: SyncSnapshot;
  gates?: { head: string };
  notesHead?: string;
  bundle?: { head: string; version: string; digest: string; iosHead?: string };
}

const EXIT_CONFLICT = 2;
const EXIT_STALE = 3;
const MANIFEST_PATH = "downstream/fork.json";
const PROTOCOL_PATH = "packages/contracts/src/environment.ts";
const RELEASE_REPOSITORY = `${PERSONAL_DISTRIBUTION.repository.owner}/${PERSONAL_DISTRIBUTION.repository.name}`;
const MACOS_WORKFLOW = "personal-macos-release.yml";
const IOS_WORKFLOW = "personal-ios-release.yml";
/** How far back to look for a green upstream commit. */
const UPSTREAM_SEARCH_DEPTH = 30;

// oxlint-disable-next-line effecttsgo/extends-native-error -- a plain script with no Effect runtime.
class SyncStop extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function run(command: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv): string {
  return NodeChildProcess.execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...(env ? { env: { ...process.env, ...env } } : {}),
  }).trim();
}

function attempt(command: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) {
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

/** Streams output so long checks stay visible. */
function step(label: string, command: string, args: ReadonlyArray<string>) {
  console.log(`\n▶ ${label}`);
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new SyncStop(`Gate failed: ${label}.`);
}

const git = (...args: string[]) => run("git", args);
const gh = (...args: string[]) => run("gh", args);

const repoRoot = git("rev-parse", "--show-toplevel");
process.chdir(repoRoot);
const stateDir = NodePath.join(
  NodePath.resolve(git("rev-parse", "--git-common-dir")),
  "tangent-sync",
);
NodeFS.mkdirSync(stateDir, { recursive: true });
const statePath = NodePath.join(stateDir, "state.json");
const reportPath = NodePath.join(stateDir, "conflict-report.md");
const notesPath = NodePath.join(stateDir, "release-notes.md");
const MAX_NOTES_LENGTH = 30_000;
const vp = NodeFS.existsSync("node_modules/.bin/vp")
  ? NodePath.resolve("node_modules/.bin/vp")
  : "vp";

const readManifest = (): Manifest => JSON.parse(NodeFS.readFileSync(MANIFEST_PATH, "utf8"));
const readState = (): SyncState => {
  if (!NodeFS.existsSync(statePath)) throw new SyncStop("No sync in progress; run `rebase` first.");
  return JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
};
const writeState = (state: SyncState) =>
  NodeFS.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

const rebaseInProgress = () =>
  ["rebase-merge", "rebase-apply"].some((name) =>
    NodeFS.existsSync(NodePath.join(git("rev-parse", "--git-dir"), name)),
  );

function currentBranch(): string {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch === "HEAD") throw new SyncStop("Check out the stack branch first.");
  return branch;
}

function requireCleanTree() {
  if (git("status", "--porcelain") !== "") throw new SyncStop("The working tree is not clean.");
}

function fetchUpstream(branch: string): string {
  git("fetch", "--quiet", "upstream", `+refs/heads/${branch}:refs/remotes/upstream/${branch}`);
  return git("rev-parse", `refs/remotes/upstream/${branch}`);
}

// Personal and upstream repositories are public. Local verification needs no write credentials.
let authenticated: boolean | undefined;
function githubRead(path: string): string {
  authenticated ??=
    NodeChildProcess.spawnSync("gh", ["auth", "status", "--hostname", "github.com"], {
      stdio: "ignore",
    }).status === 0;
  if (authenticated) return gh("api", path);
  return run("curl", ["--fail", "--silent", "--show-error", "https://api.github.com/" + path]);
}

/**
 * The newest upstream commit whose GitHub checks are green. Upstream pushes to its branch often,
 * and its head can be red or still running; syncing onto it would waste the run.
 */
function greenUpstreamCommit(
  manifest: Manifest,
  head: string,
): { sha: string | null; headState: string } {
  let headState = "unknown";
  const commits = git(
    "rev-list",
    "--first-parent",
    "-n",
    String(UPSTREAM_SEARCH_DEPTH),
    head,
  ).split("\n");
  for (const sha of commits) {
    const runs = JSON.parse(
      githubRead(`repos/${manifest.upstream.repository}/commits/${sha}/check-runs?per_page=100`),
    );
    const state = checkRunsState(runs.check_runs, manifest.upstream.requiredChecks);
    if (sha === head) headState = state;
    if (state === "green") return { sha, headState };
  }
  return { sha: null, headState };
}

function footprint(): Footprint {
  return JSON.parse(run(process.execPath, ["scripts/check-fork.ts", "--json"]));
}

function snapshot(manifest: Manifest, upstreamRev: string): SyncSnapshot {
  const protocol = attempt("git", ["show", `${upstreamRev}:${PROTOCOL_PATH}`]);
  return {
    footprint: footprint(),
    protocolVersion: protocol.ok ? parseProtocolVersion(protocol.stdout) : null,
    features: Object.keys(manifest.features),
  };
}

type ReleaseRun = { head_sha: string; status: string; conclusion: string | null; html_url: string };
function releaseRuns(workflow: string): ReleaseRun[] {
  return JSON.parse(
    githubRead(`repos/${RELEASE_REPOSITORY}/actions/workflows/${workflow}/runs?per_page=30`),
  ).workflow_runs;
}

function lastRun(head: string, workflow: string) {
  return releaseRuns(workflow).find((entry) => entry.head_sha === head);
}

// A CI repair can leave the already dispatched iOS release completely unchanged.
// Keep the real source SHA and consult GitHub for the result, including on resume.
function iosRun(head: string) {
  const runs = releaseRuns(IOS_WORKFLOW);
  const direct = runs.find((entry) => entry.head_sha === head);
  if (direct || !NodeFS.existsSync(statePath)) return direct;
  const bundle = readState().bundle;
  if (bundle?.head !== head || !bundle.iosHead) return undefined;
  return runs.find((entry) => entry.head_sha === bundle.iosHead);
}

function inFlight(run?: ReleaseRun) {
  return run !== undefined && run.status !== "completed";
}

function publishedVersion(head: string) {
  const tag = latestReleaseTag();
  return git("rev-parse", tag + "^{commit}") === head ? tag.slice("personal-v".length) : undefined;
}

function status() {
  const manifest = readManifest();
  const upstreamHead = fetchUpstream(manifest.upstream.branch);
  const green = greenUpstreamCommit(manifest, upstreamHead);
  const head = git("rev-parse", "HEAD");
  git("fetch", "--quiet", "--tags", "origin");
  const latest = lastRun(head, MACOS_WORKFLOW);
  const ios = iosRun(head);
  const headReleased = Boolean(publishedVersion(head));
  const report = {
    upstreamBranch: manifest.upstream.branch,
    upstreamHead,
    upstreamHeadChecks: green.headState,
    upstreamGreen: green.sha,
    baseline: manifest.baseline,
    upstreamMoved: green.sha !== null && green.sha !== manifest.baseline,
    head,
    headReleased,
    ios,
    lastRelease: latest
      ? {
          headSha: latest.head_sha,
          status: latest.status,
          conclusion: latest.conclusion,
          url: latest.html_url,
        }
      : null,
  };
  const action =
    inFlight(latest) || inFlight(ios)
      ? "monitor"
      : !headReleased || ios?.conclusion !== "success"
        ? "resume"
        : report.upstreamMoved
          ? "sync"
          : "nothing-to-do";
  console.log(JSON.stringify({ action, ...report }, null, 2));
}

function rebase() {
  if (rebaseInProgress()) throw new SyncStop("A rebase is already in progress; use `continue`.");
  requireCleanTree();
  const branch = currentBranch();
  const manifest = readManifest();
  const target = manifest.upstream.branch;
  const green = greenUpstreamCommit(manifest, fetchUpstream(target));
  if (green.sha === null) {
    console.log(
      `No green commit in the last ${UPSTREAM_SEARCH_DEPTH} of ${target}; waiting for upstream.`,
    );
    return;
  }
  const newBase = green.sha;
  if (process.argv[3] && process.argv[3] !== newBase)
    throw new SyncStop(
      "Green upstream changed. Review the new target before replaying.",
      EXIT_STALE,
    );
  if (!attempt("git", ["merge-base", "--is-ancestor", manifest.baseline, newBase]).ok)
    throw new SyncStop(
      "Upstream would move backward or diverge. Refresh the upstream comparison.",
      EXIT_STALE,
    );
  git("fetch", "--quiet", "origin");
  const origin = attempt("git", ["rev-parse", `refs/remotes/origin/${branch}`]);
  if (branch === "main" && (!origin.ok || origin.stdout !== git("rev-parse", "HEAD"))) {
    throw new SyncStop(
      "Reconcile the pending local stack with origin/main before a new replay.",
      EXIT_STALE,
    );
  }
  git("config", "rerere.enabled", "true");
  git("config", "rerere.autoupdate", "true");
  const state: SyncState = {
    branch,
    originBefore: origin.ok ? origin.stdout : null,
    baselineBefore: manifest.baseline,
    newBase,
    before: snapshot(manifest, manifest.baseline),
  };
  writeState(state);
  if (newBase === manifest.baseline) {
    console.log(`Already on ${target} at ${newBase.slice(0, 10)}; nothing to rebase.`);
    return;
  }
  const result = attempt(
    "git",
    ["rebase", "-i", "--autosquash", "--onto", newBase, manifest.baseline, branch],
    { GIT_SEQUENCE_EDITOR: ":" },
  );
  if (!result.ok) return stopForConflict(state);
  finishRebase(state);
}

function resume() {
  const state = readState();
  if (!rebaseInProgress()) return finishRebase(state);
  if (git("diff", "--name-only", "--diff-filter=U") !== "") {
    throw new SyncStop("Conflicts remain; resolve and `git add` them first.", EXIT_CONFLICT);
  }
  const result = attempt("git", ["rebase", "--continue"], { GIT_EDITOR: "true" });
  if (!result.ok) return stopForConflict(state);
  finishRebase(state);
}

function stopForConflict(state: SyncState): never {
  const manifest = readManifest();
  const stopped = attempt("git", [
    "log",
    "-1",
    "--format=%H%x1f%s%x1f%(trailers:key=Fork-Feature,valueonly,separator=%x2C)",
    "REBASE_HEAD",
  ]);
  const [sha = "", subject = "", features = ""] = stopped.stdout.split("\x1f");
  const conflicted = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  const records = features
    .split(",")
    .map((feature) => feature.trim())
    .filter(Boolean)
    .map((feature) => `- ${feature}: ${manifest.features[feature] ?? "unknown feature"}`);
  const upstreamChanges = conflicted.length
    ? attempt("git", [
        "log",
        "--oneline",
        "-n",
        "20",
        `${state.baselineBefore}..${state.newBase}`,
        "--",
        ...conflicted,
      ]).stdout
    : "";
  NodeFS.writeFileSync(
    reportPath,
    [
      "# Tangent sync conflict",
      "",
      `Replaying \`${sha.slice(0, 10)}\` ${subject}`,
      "",
      "Owning records:",
      ...(records.length ? records : ["- none (the commit has no Fork-Feature trailer)"]),
      "",
      "Conflicted files:",
      ...conflicted.map((path) => `- ${path}`),
      "",
      "Upstream commits touching them:",
      "```",
      upstreamChanges || "(none found)",
      "```",
      "",
    ].join("\n"),
  );
  throw new SyncStop(`Conflict while replaying ${subject}. Report: ${reportPath}`, EXIT_CONFLICT);
}

/** Records the new baseline as a fixup of the maintenance commit and folds it in. */
function finishRebase(state: SyncState) {
  const manifest = readManifest();
  if (manifest.baseline !== state.newBase) {
    manifest.baseline = state.newBase;
    NodeFS.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    const maintenance = git(
      "log",
      "--reverse",
      "--format=%s%x1f%(trailers:key=Fork-Feature,valueonly)",
      `${state.newBase}..HEAD`,
    )
      .split("\n")
      .map((line) => line.split("\x1f"))
      .find(
        ([subject, trailer]) =>
          trailer?.trim() === "FORK-MAINT-001" && !subject!.startsWith("fixup!"),
      );
    if (!maintenance) throw new SyncStop("No FORK-MAINT-001 commit found in the stack.");
    git("add", MANIFEST_PATH);
    git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", `fixup! ${maintenance[0]}`);
    const squash = attempt("git", ["rebase", "-i", "--autosquash", state.newBase], {
      GIT_SEQUENCE_EDITOR: ":",
    });
    if (!squash.ok) throw new SyncStop(`Could not fold the baseline update: ${squash.stderr}`);
  }
  const { gates: _gates, ...rest } = state;
  writeState(rest);
  console.log(`Stack is on ${manifest.upstream.branch} at ${state.newBase.slice(0, 10)}.`);
}

/** Local candidate checks have no release side effects and never authorize publication. */
function verify(native = process.argv[3] === "--native") {
  requireCleanTree();
  if (rebaseInProgress()) throw new SyncStop("Finish the rebase first.");
  const head = git("rev-parse", "HEAD");
  const focused = new Set(Object.values(footprint()).flatMap((entry) => entry.tests ?? []));
  if (!focused.size) throw new SyncStop("Fork inventory returned no tests.");
  // These upstream suites inspect every component, including new fork files.
  // A build can succeed even when React skips a component or a feed imports itself.
  focused.add("apps/mobile/src/dependency-graph.test.ts");
  focused.add("apps/mobile/src/reactCompilerCoverage.test.ts");
  focused.add("apps/web/src/reactCompilerCoverage.test.ts");
  // The policy compatibility fixture must cover fork settings too.
  focused.add("apps/server/src/policy/ManagedPolicy.test.ts");
  step("workspace", vp, ["run", "check"]);
  step("translations", process.execPath, ["scripts/i18n-check.ts"]);
  step("unused code", process.execPath, ["scripts/knip-check.ts"]);
  step("fork tests", vp, ["test", "run", ...focused]);
  if (native) step("mobile native lint", vp, ["run", "lint:mobile"]);
  requireCleanTree();
  if (head !== git("rev-parse", "HEAD")) throw new SyncStop("HEAD changed during verification.");
  console.log(`Local checks passed for ${head}. No release gates were recorded.`);
}

async function gates() {
  const state = readState();
  if (rebaseInProgress()) throw new SyncStop("Finish the rebase first.");
  requireCleanTree();
  const head = git("rev-parse", "HEAD");
  step("install dependencies", vp, ["install", "--frozen-lockfile"]);
  verify(true);
  step("check-fork", process.execPath, ["scripts/check-fork.ts"]);
  await startupCheck();
  requireCleanTree();
  if (head !== git("rev-parse", "HEAD")) throw new SyncStop("HEAD changed during local checks.");
  writeState({ ...state, gates: { head } });
  console.log("\nAll gates passed.");
}

// A reset connection can lose the receipt after a successful push. Read the
// remote ref before trying again, and never overwrite a concurrent change.
function pushBranch(branch: string, head: string, expected?: string | null) {
  const ref = `refs/heads/${branch}`;
  const readHead = () => git("ls-remote", "--refs", "origin", ref).split("\t")[0] || null;
  const before = readHead();
  if (before === head) return;
  if (expected !== undefined && before !== expected)
    throw new SyncStop(
      `origin/${branch} moved during review. Check the new commit first.`,
      EXIT_STALE,
    );
  const result = attempt("git", [
    "push",
    "--quiet",
    `--force-with-lease=${ref}:${before ?? ""}`,
    "origin",
    `${head}:${ref}`,
  ]);
  if (readHead() !== head)
    throw new SyncStop(`Could not confirm origin/${branch} at ${head}. ${result.stderr}`);
}

function bundleFile(head: string, version: string) {
  return NodePath.join(stateDir, "bundles", head, version, "mini.tar");
}

function checksum(file: string) {
  const digest = run("/usr/bin/shasum", ["-a", "256", file]).split(" ")[0];
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new SyncStop("Cannot verify Mac bundle.");
  return digest;
}

function build() {
  requireCleanTree();
  const head = git("rev-parse", "HEAD");
  const state = readState();
  if (state.gates?.head !== head) throw new SyncStop("Run local gates on this commit first.");
  git("fetch", "--quiet", "--tags", "origin");
  if (publishedVersion(head)) throw new SyncStop("This commit is already published.");
  const releases = gh(
    "api",
    "--paginate",
    `repos/${RELEASE_REPOSITORY}/releases`,
    "--jq",
    ".[].tag_name",
  );
  const version = nextPatchVersion([
    ...git("tag", "--list", "personal-v*").split("\n"),
    ...releases.split("\n"),
  ]);
  const file = bundleFile(head, version);
  if (
    state.bundle?.head === head &&
    state.bundle.version === version &&
    NodeFS.existsSync(file) &&
    checksum(file) === state.bundle.digest
  ) {
    console.log(`Already built ${file}`);
    return;
  }
  step("build and smoke-test on the mini", "/bin/bash", [
    "scripts/tangent-mac.sh",
    version,
    NodePath.dirname(file),
  ]);
  requireCleanTree();
  if (git("rev-parse", "HEAD") !== head) throw new SyncStop("HEAD changed while packaging.");
  const prior = state.bundle;
  const source = prior?.iosHead ?? prior?.head;
  const iosHead =
    prior?.version === version &&
    source &&
    source !== head &&
    attempt("git", [
      "diff",
      "--quiet",
      source,
      head,
      "--",
      ".",
      ":(exclude)docs/fork/**",
      ":(exclude)scripts/tangent-sync.ts",
      ":(exclude)apps/server/src/policy/fixtures/current.json",
      ":(exclude)apps/server/src/cloud/servicePreflight.test.ts",
      ":(exclude)apps/server/src/entrypoint.test.ts",
      ":(exclude)apps/server/src/environment/DirectEndpoints.test.ts",
      ":(exclude)apps/web/src/components/files/BrowserDocumentFrame.browser.test.tsx",
    ]).ok
      ? source
      : undefined;
  writeState({
    ...state,
    bundle: { head, version, digest: checksum(file), ...(iosHead ? { iosHead } : {}) },
  });
}

function stageBundle(head: string, file: string) {
  const tag = `mini-${head}`;
  const repo = ["-R", RELEASE_REPOSITORY];
  const view = attempt("gh", [
    "release",
    "view",
    tag,
    ...repo,
    "--json",
    "isDraft,targetCommitish,author",
  ]);
  if (!view.ok) {
    gh(
      "release",
      "create",
      tag,
      ...repo,
      "--draft",
      "--target",
      head,
      "--title",
      `Mac signing input ${head}`,
      "--notes",
      "Temporary unsigned signing input.",
    );
  } else {
    const draft = JSON.parse(view.stdout);
    if (
      !draft.isDraft ||
      draft.targetCommitish !== head ||
      draft.author.login !== PERSONAL_DISTRIBUTION.repository.owner
    )
      throw new SyncStop("Staging tag belongs to a different release.");
  }
  gh("release", "upload", tag, ...repo, file, "--clobber");
}

/**
 * Upgrade smoke test with no user data: the previous release's server creates a database in an
 * empty temp home, then the new build starts against it, running its migrations (and, across the
 * v2 cutover, the v1 import). Only processes spawned here are stopped.
 */
async function startupCheck() {
  console.log("\n▶ startup check");
  const previous = previousReleaseServer();
  const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tangent-startup-"));
  try {
    await bootServer(`previous release ${previous.version}`, previous.executable, [], baseDir);
    await bootServer("new build", process.execPath, ["apps/server/src/bin.ts"], baseDir);
    console.log(`The new build started on a database created by ${previous.version}.`);
  } finally {
    NodeFS.rmSync(baseDir, { recursive: true, force: true });
  }
}

/** The newest published (not draft, not prerelease) Tangent release tag. */
function latestReleaseTag(): string {
  const tag: unknown = JSON.parse(
    githubRead(`repos/${RELEASE_REPOSITORY}/releases/latest`),
  ).tag_name;
  if (typeof tag !== "string" || !/^personal-v\d+\.\d+\.\d+$/.test(tag))
    throw new SyncStop("Expected a stable personal release.");
  return tag;
}

/**
 * Drafts release notes: upstream's user-facing commits since the last release, and a Tangent
 * section for the agent to fill in. The agent edits the file before `publish`.
 */
function notes() {
  const state = readState();
  const head = git("rev-parse", "HEAD");
  git("fetch", "--quiet", "--tags", "origin");
  const lastTag = latestReleaseTag();
  const manifest = readManifest();
  const previous = attempt("git", ["show", `${lastTag}:${MANIFEST_PATH}`]);
  const lastBaseline = previous.ok ? (JSON.parse(previous.stdout) as Manifest).baseline : null;
  const subjects = (...range: string[]) =>
    attempt("git", ["log", "--no-merges", "--format=%s", ...range])
      .stdout.split("\n")
      .filter(Boolean);
  const entries = releaseNoteEntries(
    lastBaseline
      ? subjects(`${lastBaseline}..${manifest.baseline}`)
      : subjects("-50", manifest.baseline),
  );
  const section = (title: string, items: ReadonlyArray<string>) =>
    items.length === 0
      ? []
      : [
          `### ${title}`,
          "",
          ...items.slice(0, 40).map((item) => `- ${item}`),
          ...(items.length > 40 ? [`- …and ${items.length - 40} more`] : []),
          "",
        ];
  const draft = [
    "## Upstream",
    "",
    `Changes from \`${manifest.upstream.branch}\` since ${lastTag}.`,
    "",
    ...section("Features", entries.features),
    ...section("Fixes", entries.fixes),
    ...section("Performance", entries.performance),
    "## Tangent",
    "",
    "- TODO: fork feature changes, conflicts resolved and how.",
    "",
  ].join("\n");
  NodeFS.writeFileSync(notesPath, draft);
  writeState({ ...state, notesHead: head });
  console.log(`Draft release notes: ${notesPath}\n\n${draft}`);
}

/** The latest published release's standalone server, downloaded once and verified. */
function previousReleaseServer(): { version: string; executable: string } {
  const tag = latestReleaseTag();
  const version = tag.replace(/^personal-v/, "");
  const host = {
    platform: Effect.runSync(HostProcess.Platform),
    arch: Effect.runSync(HostProcess.Architecture),
  };
  const platformKey = cliArchivePlatformKey(host.platform, host.arch);
  if (platformKey === undefined || platformKey.startsWith("win32")) {
    throw new SyncStop(`No release server archive for ${host.platform}-${host.arch}.`);
  }
  const directory = NodePath.join(stateDir, "releases", version);
  const executable = NodePath.join(directory, "t3");
  if (NodeFS.existsSync(executable)) return { version, executable };
  const archive = cliArchiveFileName(version, platformKey);
  const download = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tangent-release-"));
  try {
    for (const name of [archive, CLI_RELEASE_CHECKSUMS_FILE]) {
      run("curl", [
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--output",
        NodePath.join(download, name),
        `https://github.com/${RELEASE_REPOSITORY}/releases/download/${tag}/${name}`,
      ]);
    }
    const expected = parseChecksums(
      NodeFS.readFileSync(NodePath.join(download, CLI_RELEASE_CHECKSUMS_FILE), "utf8"),
    ).get(archive);
    const actual = NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.join(download, archive)))
      .digest("hex");
    if (expected !== actual) throw new SyncStop(`Checksum mismatch for ${archive}.`);
    NodeFS.mkdirSync(directory, { recursive: true });
    run("tar", ["-xzf", NodePath.join(download, archive), "-C", directory, "--strip-components=1"]);
  } catch (error) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
    throw error;
  } finally {
    NodeFS.rmSync(download, { recursive: true, force: true });
  }
  return { version, executable };
}

/** Starts a server on the given home, waits until it listens and answers HTTP, then stops it. */
async function bootServer(
  label: string,
  command: string,
  args: ReadonlyArray<string>,
  baseDir: string,
) {
  const ready = NodePath.join(baseDir, "userdata", "server-runtime.json");
  NodeFS.rmSync(ready, { force: true });
  const port = await freePort();
  const logPath = NodePath.join(baseDir, `${label.replaceAll(/\W+/g, "-")}.log`);
  const log = NodeFS.openSync(logPath, "w");
  const child = NodeChildProcess.spawn(
    command,
    [...args, "--base-dir", baseDir, "--port", String(port), "--host", "127.0.0.1", "--no-browser"],
    { stdio: ["ignore", log, log] },
  );
  try {
    const deadline = Date.now() + 180_000;
    // The runtime file is the server's own "listening" signal.
    while (!NodeFS.existsSync(ready)) {
      if (child.exitCode !== null)
        throw new SyncStop(`${label} exited during startup:\n${tail(logPath)}`);
      if (Date.now() > deadline)
        throw new SyncStop(`${label} did not start in time:\n${tail(logPath)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const response = await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`);
    if (response.status >= 500) {
      throw new SyncStop(`${label} answered HTTP ${response.status}:\n${tail(logPath)}`);
    }
    const databases = NodeFS.readdirSync(NodePath.dirname(ready)).filter((name) =>
      name.endsWith(".sqlite"),
    );
    console.log(
      `${label} started and answered HTTP ${response.status}; databases: ${databases.join(", ") || "none"}.`,
    );
  } finally {
    await stop(child);
    NodeFS.closeSync(log);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Stops only the process this script spawned. */
async function stop(child: NodeChildProcess.ChildProcess) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
  await exited;
  clearTimeout(timer);
}

const tail = (path: string) => NodeFS.readFileSync(path, "utf8").split("\n").slice(-40).join("\n");

function decide() {
  requireCleanTree();
  const state = readState();
  const head = git("rev-parse", "HEAD");
  if (state.gates?.head !== head) {
    throw new SyncStop("Run gates for this commit before publishing.", EXIT_STALE);
  }
  const manifest = readManifest();
  const reasons = reviewChanges({
    before: state.before,
    after: snapshot(manifest, manifest.baseline),
  });
  console.log(JSON.stringify({ publish: true, notices: reasons }, null, 2));
}

function publish() {
  decide();
  const state = readState();
  const branch = currentBranch();
  if (branch !== "main") throw new SyncStop("Release workflows only run from main.");
  const head = git("rev-parse", "HEAD");
  if (state.notesHead !== head || !NodeFS.existsSync(notesPath)) {
    throw new SyncStop("Draft and edit the release notes first: run `notes`.");
  }
  const releaseNotes = NodeFS.readFileSync(notesPath, "utf8").trim();
  if (releaseNotes.includes("TODO:"))
    throw new SyncStop(`Finish the release notes in ${notesPath}.`);
  if (releaseNotes.length > MAX_NOTES_LENGTH) {
    throw new SyncStop(`Release notes exceed ${MAX_NOTES_LENGTH} characters; shorten them.`);
  }
  git("fetch", "--quiet", "--tags", "origin");
  if (state.branch !== branch || !state.originBefore || state.newBase !== readManifest().baseline)
    throw new SyncStop("Sync state does not belong to this main stack.");
  const mac = lastRun(head, MACOS_WORKFLOW);
  const ios = iosRun(head);
  if (inFlight(mac) || (inFlight(ios) && ios?.head_sha === head)) {
    console.log("Release in progress. Monitor the existing runs.");
    return;
  }
  const published = publishedVersion(head);
  const bundle = state.bundle;
  const version = published ?? bundle?.version;
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new SyncStop("Run build before publish.");
  if (!published) {
    const file = bundleFile(head, version);
    if (!bundle || bundle.head !== head || bundle.digest !== checksum(file))
      throw new SyncStop("Run build for this revision.");
  }
  requireCleanTree();
  if (git("rev-parse", "HEAD") !== head) throw new SyncStop("HEAD changed before push.");
  pushBranch(branch, head, state.originBefore);
  // GitHub rejects a draft whose target commit has not reached the repository yet.
  if (!published && bundle) {
    stageBundle(head, bundleFile(head, version));
    requireCleanTree();
    const remote = git("ls-remote", "--refs", "origin", "refs/heads/main").split("\t")[0];
    if (git("rev-parse", "HEAD") !== head || remote !== head)
      throw new SyncStop("Main changed during upload. Review before dispatch.", EXIT_STALE);
    console.log(
      gh(
        "workflow",
        "run",
        MACOS_WORKFLOW,
        "-R",
        RELEASE_REPOSITORY,
        "--ref",
        branch,
        "-f",
        `version=${version}`,
        "-f",
        `digest=${bundle.digest}`,
        "-F",
        `notes=@${notesPath}`,
      ),
    );
  }
  if (!inFlight(ios) && ios?.conclusion !== "success") {
    const mode = process.argv.includes("--native") || ios ? "build" : "auto";
    console.log(
      gh(
        "workflow",
        "run",
        IOS_WORKFLOW,
        "-R",
        RELEASE_REPOSITORY,
        "--ref",
        branch,
        "-f",
        `mode=${mode}`,
        "-f",
        `message=Tangent ${version}`,
        "-f",
        `version=${version}`,
      ),
    );
  }
  // GitHub enables newly added workflow files, including ones a sync brings in from upstream.
  const workflows = JSON.parse(
    gh("workflow", "list", "-R", RELEASE_REPOSITORY, "--all", "--json", "path,state"),
  ) as Array<{ path: string; state: string }>;
  for (const workflow of workflows) {
    const file = NodePath.basename(workflow.path);
    if (workflow.state === "active" && !file.startsWith("personal-")) {
      gh("workflow", "disable", file, "-R", RELEASE_REPOSITORY);
      console.log(`Disabled upstream workflow ${file}.`);
    }
  }
}

const commands: Record<string, () => unknown> = {
  status,
  rebase,
  continue: resume,
  verify,
  gates,
  build,
  startup: startupCheck,
  notes,
  decide,
  publish,
};

const usage = `Usage: node scripts/tangent-sync.ts <${Object.keys(commands).join("|")}>`;
if (process.argv[2] === "--help") {
  console.log(usage);
  process.exit(0);
}
const command = commands[process.argv[2] ?? ""];
if (!command) {
  console.error(usage);
  process.exit(1);
}
try {
  await command();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof SyncStop ? error.exitCode : 1);
}
