# FORK-DIST-001: Tangent distribution

## Why

Tangent must run beside the official T3 Code app without sharing its state, updates, or identity.
It also has to update itself on headless hosts, such as the Hermes box, that only run the server.
Without a separate identity, the official app's updater could replace the fork, and the two apps
would read and write the same database.

## Behavior

Identity lives in [`downstream/config.ts`](../../downstream/config.ts). The mobile-only slice is
[`downstream/mobile-config.ts`](../../downstream/mobile-config.ts); Expo and mobile code import only
that slice, so desktop-only changes never alter the iOS runtime fingerprint.

- GitHub repository `bpdev97/tangent`. Releases are tagged `personal-vX.Y.Z` and carry
  `tangent-server-X.Y.Z-<platform>` archives for `darwin-arm64`, `linux-x64`, and `linux-arm64`,
  plus `SHA256SUMS`.
- State root `~/.bpdev-code`. Electron profiles `bpdev-code-v2` (and `bpdev-code-dev` in
  development), so Chromium data is never shared with the official app.
- Background service `tangent.service` on Linux and `com.bpdev97.tangent.service` on macOS, so it
  installs beside, never over, the official service.
- macOS bundle `com.bpdev97.t3code.macos`, product name `Tangent`, URL schemes `bpdev-code` and
  `bpdev-code-dev`. The renderer keeps upstream's private `t3code://app` origin: it is scoped to the
  app process and needs no server CORS change.
- iOS bundle `com.bpdev97.t3code.ios`, Apple team `BL9B7SKPHX`, App Store Connect app `6790012550`,
  Expo project `@bpdev97/t3-code-personal` (`8c5853ac-04f2-4d67-9f59-a699cb3c9776`) on the
  `personal` channel, URL scheme `bpdev-code`. The Expo config ships iOS only.
- The manual server-update command shown in the web client is always `t3 update <version>`.
  Upstream picks a command from how `t3` was installed (`npx`, `pnpm dlx`, `bunx`, or a global npm
  install), and every one of them would install upstream's package. The button label and toast
  around the command stay upstream's.
- The personal build has no Clerk, managed relay, or passkey entitlements. Desktop passkey signing
  runs only when a provisioning profile is configured. Mobile connects directly over LAN or tailnet.
- The mini compiles and smoke-tests the app and macOS server with `scripts/tangent-mac.sh`.
  Stage outside the checkout and resolve the bundle cache symlink before setting TMPDIR
  so the packaged server import check sees only the real ancestor directories.
  The Mac workflow checks the staged archive's SHA-256 and verifies its source and version.
  `scripts/tangent-sign.sh` signs the existing binaries and packages the installer and ZIP.
  Only the transfer and release jobs can write repository contents. The signing job runs
  on a hosted Intel Mac. Only publish after CI, notarization and Linux builds succeed.
  Keep action pins current and verify their upstream repository. iOS waits on EAS.
- `personal-ci.yml` skips upstream's `AttachmentFilePreview.browser.test.tsx`: its waits fit
  upstream's 8-vCPU runners and time out on GitHub's 4-vCPU `ubuntu-latest` (2026-10-26). Upstream
  CI still runs it. Drop the skip when the file passes on `ubuntu-latest` or Tangent CI moves to a
  larger runner.
- `personal-ci.yml` runs the web tests with `--testTimeout=60000` instead of upstream's 15 seconds:
  `ChatView.browser.test.tsx` boots the whole app, which takes about 9 seconds on upstream's 8-vCPU
  runners and timed out twice on `ubuntu-latest` (2026-10-30). The flag overrides the timeout set
  in `apps/web/vite.config.ts`. Drop it if Tangent CI moves to a larger runner.
- `personal-ci.yml` runs the web tests in two shards of their own job, as upstream does: in the
  shared Test job, headless Chromium closed partway through the suite twice (2026-11-20).
- `personal-ci.yml` also skips upstream's `apps/server/src/storageCleanup.test.ts`: Git 2.56 on
  `ubuntu-latest` reports a broken worktree as "gitfile does not point to a valid repository",
  which the test does not expect (2026-10-29). Drop the skip once upstream handles that wording.
- Tangent's Linux jobs run on `ubuntu-24.04`, as upstream's do. `ubuntu-latest` became Ubuntu 26.04
  in November 2026, where Playwright has no headless Chromium, and Linux server archives built there
  would need a newer glibc. Move with upstream.

Deliberately not carried: renaming in-app text, permission prompts, CLI messages, or artwork;
Linux and Windows desktop identity and Windows server archives (Tangent ships only macOS desktop
and macOS and Linux servers); and the old fork's
streaming server-archive download. Upstream buffers the archive in memory and keeps each installed
runtime version for rollback; propose a streaming download upstream if memory on small hosts
becomes a problem.

## Upstream hooks

- `apps/server/src/os-jank.ts` and `apps/server/src/cli/browser.ts` use the Tangent home for
  implicit CLI state and sudo browser setup. Explicit home overrides still win. Verify with
  `apps/server/src/os-jank.test.ts`. In `cloud/servicePreflight.test.ts`, verify that recovery
  commands always pass `--base-dir`, including for both the Tangent and upstream homes.

Code, each marked `Tangent(FORK-DIST-001)` where it is not self-evident:

- Desktop: `DesktopEnvironment.ts` (product name), `DesktopAppIdentity.ts` (the Electron runtime
  name stays the display name; upstream builds `T3 Code <stage>` to drop its parentheses, which
  Tangent's names never had), `DesktopStatePaths.ts` (state root),
  `DesktopUserData.ts` (Electron profile names), `scripts/electron-launcher.mjs` (dev bundle
  identity), `apps/desktop/tsconfig.json` (includes `downstream/`).
- Server: `cloud/bootService.ts` (service name, launchd label and
  `~/Library/Logs/Tangent/boot-service.log` for new or repaired Mac agents),
  `cloud/servicePreflight.ts` (personal installer URL and service recovery commands).
  The first safe rollback version is `personal-v0.2.32`, the first tag containing both
  the WAL snapshot fix `8a35ffa0c4` and locked restore `0f489c8fd0`. Test older, unknown
  and first supported launchers in `cloud/servicePreflight.test.ts`. A safe installed
  replacement for the same home allows a restart recommendation. The short refusal
  links to `docs/user/tangent-updating.md` via `packages/contracts/src/server.ts`.
  Client runtime `state/server.ts` accepts that exact additional guide URL.
  Keep the guide’s stop commands covered by preflight tests and check link handling
  in `packages/client-runtime/src/state/server.test.ts`.
  `entrypoint.test.ts` (the Linux doctor restart fixture installs `tangent.service`),
  `cli/update.ts` (service cgroup
  name), `scripts/t3-sqlite-state.ts` (refuses to write the live Tangent database).
- Shared: `packages/shared/src/cliRelease.ts` (repository, tag prefix, archive prefix) and
  `packages/ssh/src/tunnel.ts` (remote state root, tag prefix, archive prefix).
  Keep runtime locks, staging and owner checks under the same Tangent home. SSH download
  failures link to Tangent’s installer. The launcher test harness uses that same home.
- Web: `versionSkew.ts` (manual update command, whatever the reported installation).
- Mobile: `app.config.ts`, `eas.json` (`personal` build and submit profiles), `package.json` (dev
  client schemes), `App.tsx`, `appLinking.ts`, and `pairing.ts` (Tangent URL schemes),
  `app-updates.ts` (automatic update checks stay quiet on network and dev-client errors),
  `app-store/storeUpdate.ts`, `app-store/reviewPrompt.ts` and `SettingsAboutRouteScreen.tsx`
  (keep personal iOS builds off the upstream store, including rating prompts and links),
  `CompactBrandTitle.tsx` (no Dev, Nightly, or Beta stage badge beside the header brand; its
  only helper, `lib/mobileBranding.ts`, is deleted).
- Mobile Nitro uses the shared release feed. Its `environmentUpdate.logic.test.ts` fixtures
  exercise Tangent tags and verify that an upstream tag cannot trigger a server update.
- Scripts: `build-cli-archive.ts`, `build-desktop-artifact.ts` (app ID, product and artifact names,
  macOS URL schemes, passkey signing gate), `install.sh` and `install.ps1` (run without Node, so
  they repeat the identity values), `mobile-native-client.ts` (iOS dev bundle and project name),
  `dev-runner.ts` (dev state root), `scripts/tsconfig.json` (includes `downstream/`).

Tests only change expected identity values. When upstream edits them, re-apply these substitutions:

| Upstream value                                                             | Tangent value                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `~/.t3`, `.t3/`                                                            | `~/.bpdev-code`, `.bpdev-code/`                                  |
| `t3code-v2`, `t3code-dev` (Electron profile)                               | `bpdev-code-v2`, `bpdev-code-dev`                                |
| `T3 Code (Beta)` (desktop name), `T3 Code (Nightly)`                       | `Tangent`, `Tangent Nightly`                                     |
| `T3 Code Beta`, `T3 Code Nightly`, `T3 Code Dev` (runtime name)            | `Tangent`, `Tangent Nightly`, `Tangent Dev`                      |
| `com.t3tools.t3code` (macOS app ID)                                        | `com.bpdev97.t3code.macos`                                       |
| macOS `{ name: "T3 Code", schemes: ["t3code", "t3code-dev"] }`             | `{ name: "Tangent", schemes: ["bpdev-code", "bpdev-code-dev"] }` |
| scheme-only mobile links `t3code://`, `t3code-dev://`, `t3code-preview://` | `bpdev-code://`, `bpdev-code-dev://`, `bpdev-code-preview://`    |
| `t3code.service`, `com.t3tools.t3code.service`                             | `tangent.service`, `com.bpdev97.tangent.service`                 |
| `t3-<version>-<platform>` archives                                         | `tangent-server-<version>-<platform>`                            |
| `/v<version>` release paths, `v1.2.3` tags                                 | `/personal-v<version>`, `personal-v1.2.3`                        |
| `com.t3tools.t3code` (iOS bundle ID, Android stays)                        | `com.bpdev97.t3code.ios`                                         |
| `pingdotgg/t3code`                                                         | `bpdev97/tangent`                                                |
| `npx t3@<version>` and the other install-specific commands                 | `t3 update <version>`, retaining any known launcher and base dir |

Linux and Windows expectations stay upstream's.

## Resolving conflicts

- Upstream wins on how installation, updating, packaging, and signing work. Re-apply only the
  identity values listed above.
- When upstream adds a new identity value that matters to installs, updates, service names, or
  state, read it from `downstream/config.ts`. Leave cosmetic "T3 Code" text alone.
- When upstream changes the archive layout or launcher protocol, adopt it and keep the Tangent
  archive prefix and tag prefix.

## Never

- Never fall back to the official app's state directory, update feed, service name, Electron
  profile, or release artifacts.
- Never put credentials in the repository. They live in GitHub Actions, Expo, App Store Connect, or
  deployed secret files.
- Never rebrand in-app product vocabulary or artwork.
- Never import `downstream/config.ts` from mobile or Expo code; use `downstream/mobile-config.ts`.

## Remove when

This feature exists as long as the fork is distributed separately. Individual hooks go away if
upstream adds a distribution-config seam that covers them.

Only `personal-*` workflows run in `bpdev97/tangent`. Every upstream workflow is disabled in the
repository's Actions settings rather than guarded in code, which keeps upstream's workflow files
unedited. GitHub enables newly added workflow files by default, so the sync disables any new
upstream workflow after publishing.

## Verify

Run the focused tests `check-fork` prints, plus
`vp test run apps/desktop/src/app apps/server/src/cloud apps/server/src/cli packages/ssh/src`.
Upstream's Windows cross-architecture packaging test in `scripts/build-desktop-artifact.test.ts`
fails on macOS hosts with or without Tangent. Before a release, confirm the personal identity,
build and release inputs, and workflow availability.
