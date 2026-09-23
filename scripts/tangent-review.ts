// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Read-only Git review for the sync agent.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import type { Footprint } from "./lib/tangent-sync.ts";
import type { ForkManifest } from "./lib/fork-inventory.ts";

const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
const manifest = JSON.parse(NodeFS.readFileSync("downstream/fork.json", "utf8")) as ForkManifest;
const target = git(
  "rev-parse",
  "--verify",
  "--end-of-options",
  (process.argv[2] ?? "upstream/main") + "^{commit}",
);
const footprint = JSON.parse(
  NodeChildProcess.execFileSync(process.execPath, ["scripts/check-fork.ts", "--json"], {
    encoding: "utf8",
  }),
) as Footprint;
const changed = new Set(
  git("diff", "--no-renames", "--name-only", "-z", manifest.baseline, target)
    .split("\0")
    .filter(Boolean),
);
const review = Object.entries(footprint).map(([feature, files]) => ({
  feature,
  record: manifest.features[feature],
  changedHooks: files.upstream.filter((path) => changed.has(path)),
  tests: files.tests,
}));
console.log(
  JSON.stringify(
    {
      base: manifest.baseline,
      target,
      changedPaths: changed.size,
      review,
      requiresAgentReview: target !== manifest.baseline,
    },
    null,
    2,
  ),
);
