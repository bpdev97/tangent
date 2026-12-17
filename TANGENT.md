# Tangent on your Mac and iPhone

Use the personal Mac, server and iOS builds together. Upstream owns providers, MCP,
approvals and thread history. Tangent adds isolated distribution, personal notifications,
a centered 640 pt reading column on wide iOS screens, [terminal colors](docs/user/terminal-colors.md)
and optional [voice and video](docs/fork/live.md). The [fork index](FORK.md) maps each change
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

The local IPA stays on the Mac. For TestFlight, the first release with the new media modules needs a
native **build** in Tangent iOS Release. OTA requires an existing compatible runtime.
The release workflow uses EAS cloud builds. Pair iOS with the matching Tangent host.
For notifications, keep your existing personal relay or follow [relay setup](apps/push-relay/README.md).
Verify a real approval alert and a Live Activity before retiring the old build.

## Voice and video

Use matching Tangent builds on the host and your devices. On the Mac or web app,
open **Settings → Voice → Voice conversations** for a trusted host. Save an
[OpenAI API key](https://platform.openai.com/api-keys) with GPT-Live access. A
personal Trial installation keeps its own profile. Replacing Tangent Trial in
Applications reuses that profile. A separate Preview installation uses its own data.

- Pick a voice and play a sample. Preview uses a short paid session with a fixed
  phrase and no microphone or thread content. Stop it before starting a call.
- Click the waveform on desktop or hold the idle mic on iPhone. A short tap on the
  mic still dictates. Start in an existing thread or a new local draft. The first
  saved speech or task creates the draft thread. Ending an empty call leaves it empty.
- Tangent remembers the voice notice by host on this device. The system controls
  microphone and camera permissions. Each call starts with video off.
- To share, tap the camera during a call. On iPhone open the call controls first.
  On Mac and web you can also choose a screen or window. The picker asks which
  source to share each time. On desktop, drag the corner preview or minimize it.
  Minimizing leaves sharing on. **Stop sharing** ends capture while you keep talking.
- On iOS 27 or newer, open the call controls, tap **Share screen**, then choose
  your display in Apple's picker. You can now switch apps. Other apps and
  notifications may be visible. Tangent shares video and your call mic. It
  leaves system audio out. Closing the panel keeps your screen shared.
  Tap the red screen icon to return to the controls. Choose **Stop sharing**
  to keep talking in Tangent. Stopping in another app ends the call too.
- Ending a call stops capture. Allow a moment for the last spoken words to
  reach the thread. Leaving Tangent without an active screen share ends the
  call. Screen sharing requires a new signed build with Screen Recording enabled.

### What the call can do

GPT-Live 1.2 answers ordinary questions directly. For a lookup, a project task or
an action, Tangent submits your spoken request to the chat’s selected agent.
A correction can reach a running turn. The agent chooses its tools and uses this
thread’s normal permissions. Approvals stay in the app. A spoken yes cannot grant
permission. Check the written answer for links and the details behind a summary.

Tangent saves completed speech in the same thread. A spoken recap can appear
under the written result. **Speak replies to typed messages** also lets the call
follow new messages you type in this chat. During longer jobs, only visible answer
text and progress are eligible for speech updates.

### Adjust a call

**Reply timing** sets how long the model lets you pause. **Stay active** is the
default so late results can be spoken. With **Automatic standby** enabled, speech
wakes the call. During a pause, a result may stay quiet until you speak. **Wake
sensitivity** appears only when standby is enabled. Advanced controls adjust
speaking pace, spoken detail and acknowledgment delay. Changes apply to the next
call. Reset tuning leaves your selected voice and key in place.

The selected host holds the credential. OpenAI receives call audio, any video
you explicitly share, recent conversation context and selected results. The
thread and your configured coding provider can use saved speech. Calls and voice
previews use [OpenAI API credit](https://developers.openai.com/api/docs/pricing).
Your coding provider bills agent work separately. End the call when finished.

### Other personal features

Find published release notes under **Settings → About**. An update notice appears
on each device after an eligible upgrade. Opening it fetches notes from GitHub.
For terminal colors see the [palette guide](docs/user/terminal-colors.md). On wide
iPhones the chat column centers automatically. The desktop file viewer can open a
linked disk image. Choose Download to save it, or Cancel while it transfers.

## Keep the Mac mini current

Keep a dedicated full clone with `origin` pointing to your fork and `upstream` pointing to
`https://github.com/pingdotgg/t3code`. Public status, replay and migration checks can run without GitHub credentials. Sign in with GitHub CLI for higher read limits or authorized releases. Start with
local-only runs. For each new green upstream SHA run a fresh agent with this instruction.

> Use the tangent-sync skill in local-only mode. Check status. Skip unchanged upstream.
> Review tangent-review output and affected callers before replaying the reviewed SHA.
> Preserve each feature record. Audit the resulting diff even after a clean replay.
> Install locked dependencies and run local verification. Allow two repair attempts per
> failed check. Hold on ambiguity or missing evidence. Report SHA, changed hooks,
> test results, elapsed time and usage. Never push, publish, accept holds or touch live data.

For an inexpensive scheduler preflight run `node scripts/tangent-sync.ts status`. Start
the agent only when `upstreamMoved` is true and no previous run is outstanding. Track
failed attempts separately so an interrupted replay gets attention. Local verification
needs a clean commit and cannot mark a release as approved.

## Release and rollback

Only promote from a reviewed `main` in the dedicated clone. Follow the
[sync skill](.agents/skills/tangent-sync/SKILL.md) for publishing. Its `gates` step
pushes a CI candidate. The release step updates main and dispatches the Mac/server
and iOS workflows. Keep signing and Expo credentials in their existing release environments.
Before first promotion, check pairing, a pending approval, voice on both clients, rotation
with a long thread, terminal colors and notification delivery. Keep the last good tag
and binaries available. If an upgrade fails, stop rollout and restore the matching builds
and their pre-upgrade state together. Avoid opening a migrated database with older software.
