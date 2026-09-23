# Tangent on your Mac and iPhone

Use the personal Mac, server and iOS builds together. Upstream owns providers, MCP,
approvals and thread history. Tangent adds isolated distribution, personal notifications,
a centered 640 pt reading column on wide iOS screens, [terminal colors](docs/user/terminal-colors.md)
and optional [Live voice](docs/fork/live.md). The [fork index](FORK.md) maps each change
to one replayable commit.

## Try a candidate

Use a dedicated checkout with the Node and pnpm versions in package.json, Vite+ and the
[upstream development prerequisites](docs/operations/00_development.md). Keep the original
release tag and back up the stopped service's state before any upgrade. Test with disposable
state first. Existing custom MCP entries may need to be re-entered in upstream settings.

```sh
vp install --frozen-lockfile
node scripts/tangent-sync.ts verify
export T3CODE_HOME="$(mktemp -d)"
vp run dev:desktop
```

On a Mac with Xcode, the iOS signing identity and an authenticated EAS CLI, use a clean
checkout and a new output path. Configure native lint tools once with
`brew bundle install --file apps/mobile/Brewfile`.

```sh
node scripts/tangent-sync.ts verify --native
bash scripts/tangent-ios-local.sh "$HOME/Tangent-$(git rev-parse --short HEAD).ipa"
```

The local IPA stays on the Mac. For TestFlight, the first release with WebRTC needs a
native **build** in Tangent iOS Release. OTA requires an existing compatible runtime.
The release workflow uses EAS cloud builds. Pair iOS with the matching Tangent host.
For notifications, keep your existing personal relay or follow [relay setup](apps/push-relay/README.md).
Verify a real approval alert and a Live Activity before retiring the old build.

## Turn on Live

On the **server** as the service user, run `bash scripts/tangent-live-key.sh` for the default
`~/.bpdev-code` profile. For a test host pass its absolute state directory as the argument,
for example `bash scripts/tangent-live-key.sh "$T3CODE_HOME"` in the shell above.
The hidden prompt saves a dedicated OpenAI API key in `openai-live.key` with mode 600.
Only enable this on a personal host where every client with read and operate access is
trusted to spend API credit. Use an API project with GPT-Live access and billing alerts.
Removing that file disables new calls. Stop open calls separately.

1. Open an existing thread. Tap the mic for ordinary dictation. Hold for half a second,
   then release and accept the first-use prompt. Desktop also supports Shift+Enter on the mic.
2. Ask “Which branch are we on?” Check that the transcript appears once in the right thread
   and listen for the agent's answer. Speak again while connected. Handle approvals in the UI.
3. Tap the Live or Working control to stop. Escape also works on desktop. Closing Live leaves
   submitted work running. Sessions end after 30 minutes.

OpenAI receives microphone audio and the last reply of each delegated run, which can include
private code. The voice layer may summarize that reply. Verify sensitive requests in the
thread. Live usage is billed separately from agent usage. No Live key is needed for
the rest of Tangent.

## Keep the Mac mini current

Run the [sync skill](.agents/skills/tangent-sync/SKILL.md) nightly from a dedicated
full clone on the Mac mini. Use Node from package.json, Vite+, the mobile lint tools,
Rust, Command Line Tools and an authenticated GitHub CLI. Set origin to bpdev97/tangent
and upstream to pingdotgg/t3code. Keep credentials outside the checkout.

`node scripts/tangent-sync.ts status` reports whether to sync, resume, monitor or skip.
The agent resolves conflicts and reviews hook and protocol changes. It runs `gates`,
edits `notes`, runs `build` locally and calls `publish`. On a retry the same commit
and digest reuse the local build. Check the workflow result before retrying a submission.

## Release and rollback

Only the GitHub release environment needs Apple and Expo credentials. The Intel Mac
signs the mini's arm64 app and server. Linux jobs build the other server packages.
The release job checks main, CI and the files before publishing. Keep the staging
archive free of secrets. Actions artifacts are accessible to signed-in repo readers.
Before first promotion, check pairing, a pending approval, voice on both clients, rotation
with a long thread, terminal colors and notification delivery. Keep the last good tag
and binaries available. If an upgrade fails, stop rollout and restore the matching builds
and their pre-upgrade state together. Avoid opening a migrated database with older software.
