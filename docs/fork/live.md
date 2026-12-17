# FORK-LIVE-001 · Voice and optional video

## Why

Talk in a new or existing Tangent thread while the selected coding agent handles
requests for research, tools and project changes. Keep the conversation useful
after the call and when switching coding providers.

## Behavior

### Ownership

| Concern                                                 | Source of truth                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Model ID, voices, tuning options and defaults           | `packages/contracts/src/tangentVoice.ts`                                     |
| Startup instructions and provider configuration         | `apps/server/src/tangentGptLive.ts`                                          |
| Authenticated signaling, credential storage, iOS sample | `apps/server/src/tangentRtc.ts`, `tangentLiveKeys.ts`, `tangentLiveMedia.ts` |
| Provider event translation                              | `packages/shared/src/tangentGptWire.ts`                                      |
| Connection, media disposal and source replacement       | `packages/client-runtime/src/tangentRtc.ts` and `tangentVideo.ts`            |
| Speech groups, delegation and result delivery           | `packages/client-runtime/src/tangentGptLive.ts` and `tangentLive.ts`         |
| Thread operations and storage                           | `apps/server/src/tangentLive.ts` and `tangentVoiceNotes.ts`                  |
| Transcript reads, focus refresh and save notifications  | `packages/client-runtime/src/tangentVoiceHistory.ts`                         |
| Transcript order and pending requests                   | `packages/client-runtime/src/tangentTimeline.ts`                             |
| Native media and gestures                               | `apps/mobile/src/features/voice-input` and `apps/web/src/components/chat`    |

### Media and privacy

The only call provider is [GPT-Live 1.2](https://developers.openai.com/api/docs/guides/live-conversations).
Configure the key in Voice settings on the host. Management requires both
settings-write and provider-management access. Use an atomic owner-only
`openai-live.key` replacement. The status response contains no saved key.
An upgrade leaves any old credentials alone. Only the direct OpenAI key is read.

The authenticated `/ws/tangent-live-rtc` route uses a media ticket, verifies thread
read and operate scopes, and exchanges the offer and answer with OpenAI.
Audio, video and approved data-channel events then travel directly over WebRTC.
The signaling socket lets the host close a revoked session. Clients opt into a
20-second host keepalive so proxies see traffic during long calls. It never
touches the metered connection. Ignore malformed transcript and task frames.
An explicit provider error still ends the call.
Keep provider session storage off. The server restricts the allowed event types
and the video direction. Reserve at most one send-only H.264 video track. A
reserved sender has no camera or screen source until the user chooses one.

Remember the voice notice by environment on this device. System permission and
source selection remain in effect. A new call always starts with voice alone.
Source replacement and cleanup belong in the shared media controller. Permission
denial, cancellation and stopping a share in the foreground keep audio connected.
Stop and release even a late track returned after the user ends the call.
Hiding the desktop preview keeps the sharing indicator and Stop sharing control.
On Mac and web, minimizing, hiding the window or switching apps keeps the
call, mute state and any explicitly shared source active. Stopping a share
while hidden returns to voice. Hang up, leave the chat or close the page to
release the microphone and camera. Use the chat's own window for Escape
and page exit so another window cannot hang up a pop-out's call.

On iPhone, hold the composer mic to call or use its VoiceOver action. A tap
dictates or opens Voice settings if transcription is unavailable. Keep hold
to cancel during dictation. Hide idle Send while the call gesture is available.
Keep the normal editor mounted when the call bar hides it. Meter only the local
microphone. Use one camera view across preview sizes. On wide screens subtract
the camera lane from both the outer layout and the feed’s measured column width.
On narrow screens dock it when typing or reading earlier messages.
The chat route owns the session, mute state and timer. Keep controls in the composer and show them on the route
while the composer is absent. Saving the same draft and temporarily losing the
chat connection must preserve working media. Leave the route, switch chats or
revoke permission to release capture. Give spoken replies a full turn gap before
the next question. Set WebRTC’s default speaker route before creating the peer
so the loudspeaker is the hands-free default. Keep headset selection under system control.
The iOS 27 simulator SDK lacks ScreenCaptureKit. Guard both the screen module
and the weak link to the framework.

Tangent's App Store profile cannot sign `com.apple.developer.screen-recording`.
Leave that entitlement and the `screen-capture` background mode out together.
The native module checks the mode before advertising screen sharing, so the
iPhone offers camera only. Restore both only
when Apple offers Screen Recording for this app and the profile includes it.

For a provisioned iOS 27 build, `TangentScreen.m` adapts Apple's ScreenCaptureKit picker to
the existing `react-native-webrtc` track registry. Prepare registers an empty
track. Present waits for a real screen frame before the shared controller
attaches the track. Releasing a pending or active track closes its stream.
Only the screen output feeds WebRTC. The mic still belongs to the call.

After connection, audio and mute state survive locking the phone or switching
apps. Stop camera capture and pending permission requests on backgrounding.
Never start a call in the background. Defer app updates throughout the call.
The local Live Activity shows the current thread title, duration and mute
status. Keep it separate from agent notifications and end it when capture
ends. Scope mute, unmute and hang-up intents to the current ActivityKit ID.
Use a read-only small layout for CarPlay and Apple Watch. Keep the transcript
out of the activity payload.

Build with Xcode 27 or later and keep the `audio` background mode.
No broadcast extension or extra app ID is used. Older iOS versions and Personal
Team builds keep camera and voice only. On a WebRTC upgrade check the native
track registration, release and ended event against the installed headers.

Desktop previews use a clocked silent source over WebRTC. The iOS playback-only
module uses `/ws/tangent-live-sample`. That host route supplies a fixed prompt
and silence, relays only the sample audio and closes the short session. It
accepts no arbitrary client prompt. Neither preview captures the mic or saves a turn.

### One chat

The client creates a draft once, on the first saved line or request. A successful
connection with context means this thread already exists, even if the draft UI
has yet to update. Reserve the original thread ID throughout creation. Keep
transcript writes ordered and idempotent. A lost save receipt permits one retry
of the same transcript ID. A failed write leaves the live conversation available.

A client delegation carries an offset. Match it to the recent spoken request,
allow trailing words, and dispatch the original text once, using the same stable
utterance ID for the command and native message. Ignore stale or duplicate
requests. Preserve normal steering, queueing, approvals and provider selection.
Agent search and MCP access stay behind the existing thread service. The voice
connection has no search, permission, file or shell tool.

For an explicit hang-up request the voice model delegates to the chat agent.
The thread-only `end_voice_call` tool can signal a single active voice wait on
that agent’s current run. Refuse ambiguous targets, outside clients and subagents.
Never interpret transcript or reply text as a control event. Ordinary typed
readbacks do not opt in. End capture and flush final speech as with manual hang-up,
leaving the underlying work alone.

Show partial speech locally in the active chat and draft, scoped by environment
and thread. Use the final utterance ID from the start. Keep it visible through
the save and replace it by ID. Never write or delegate a partial transcript.
On iOS, use the native markdown renderer to pace and fade incoming replies and
speech unless Reduce Motion is on. Saved history must appear immediately.
Short iOS chats grow down from the header. While following a streaming message,
let the list track the end without also shifting the viewport when the row grows.
Keep position anchoring for history loads and while reading earlier messages.
Keep earlier speech behind the same history boundary as written messages.
Only native rows advance the history loader. Web and mobile subscribe to saves
through the shared runtime. A newer save supersedes an in-flight read of that
thread. Keep a spoken status separate from the explanation of a new written
answer and order delayed deltas within an utterance by their audio offsets.

Completed speech is append-only in the thread’s existing app-context store.
Keep older speech and paired messages visible when `/clear` starts a fresh context.
`tangentVoiceRows.ts` applies upstream’s boundary to both model inputs, including a new call.
A legacy paired answer is for display only.
Merge native and spoken rows by ID. A queued request retains its queue control.
A spoken acknowledgment waits for its native question even if the agent accepts
it later. A matching native question appears once in the next call’s history,
using the original speech timestamp. Avoid text matching for user messages.
Legacy voice decisions and history remain compatible with the existing database.

During a call, follow only work requested in this chat and optionally new typed
turns. Use root assistant text visible in the projection. Send bounded sentence
updates, at most eight per run and at most one per 2.5 seconds. Ordinary progress
goes in quietly. One short finding with an answer phase may be spoken before
completion. Keep the wait RPC for the final result. Suppress an exact immediate
readback. A spoken paraphrase can still appear after the written answer.

Stay active by default. Optional standby uses speech wake. A result in standby
may wait for the user to speak. Do not synthesize user speech, open a second
call or re-dispatch a task to wake the connection.

## Upstream hooks

- The `@t3tools/contracts/tangentVoice` export, RPC definitions, permission map and settings expose the
  host API. Shared and client-runtime package exports, runtime server bindings
  and shared pairing URLs connect each client to its selected environment.
- Client runtime `operations/commands.ts` and `state/threadCommands.ts` retain the
  standalone `thread.create` command for web and mobile voice drafts. The first
  saved line can precede a turn. Verify the reserved ID and absence of a turn
  in `operations/commands.test.ts`. Drop this hook if upstream offers equivalent
  creation without sending a message.
- Server `server.ts`, `ws.ts`, `RpcAuthorization.ts` and `RpcInstrumentation.ts`
  mount and authorize signaling and chat operations. `McpAppModelContext.ts`
  filters native duplicates and scopes voice history. `ProviderSessionManager.ts`
  supplies quoted context only for drivers that need it. Codex and Claude consume
  app context through their ordinary provider path.
- `ThreadManagementService` owns pending voice waits. The orchestrator toolkit
  registers the hang-up tool. Include its serialized size in `agentContextBudget.json`
  and verify the measured total with `AgentContextBudget.test.ts`. Shared tool presentation and client work logs
  describe its result.
- Web `ChatView` and `ChatComposer` supply the scoped composer. `MessagesTimeline`
  merges speech before virtualization. `ChatCanvas` places the preview using
  existing mini-player layout and gestures. `VoiceSettingsPanel` and settings
  search mount the preferences.
- Electron `preview/Manager.ts` uses the existing session handler for explicit
  window or screen selection. Preserve browser recording. The desktop build
  script supplies macOS permission descriptions.
- `work-log/threadFeed.ts` keeps each spoken answer visible when another follows
  without an intervening prompt. Mobile `ThreadFeed` supplies the streaming state for `EnrichedMarkdownText`.
  Use the feed entry’s grouping and terminal-assistant flags for transcript spacing and
  spoken reply size estimates. Keep upstream’s estimate for other rows.
  Mobile voice settings, preferences, draft screen, thread route, detail, feed, composer
  and dictation control supply the same thread and media lifecycle. The Expo
  module registration, app config, package manifest and lockfile carry native
  camera, WebRTC and playback requirements. Use a new iOS binary on native changes.

## Resolving conflicts

Keep upstream’s authorization, data model, dictation and capture handlers.
Reattach the small mounts to the new owners. Place provider event changes in
the wire translator and application policy in the session controller. Check the
[current session schema](https://developers.openai.com/api/reference/resources/live/methods/create/)
before changing model fields. Test new dependencies on a signed iOS build.

## Never

Never include credentials in bundles, logs or client responses. Do not record
media in diagnostics, auto-enable video, replay prior work as new instructions,
authorize an action by speech, guess a destination thread, retry an ambiguous
dispatch or inject tool payloads and hidden reasoning into the call.

## Remove when

Upstream supports a two-way call on new and existing threads with equivalent
credential isolation, video controls, tool permissions and continuity. Preserve
existing conversation history during migration.

## Verify

Run `node scripts/tangent-sync.ts verify --native`. Check a disposable packaged
profile and a signed iOS build in addition to the fixture tests.

1. Decline the initial notice, then accept. Check normal dictation, a short voice
   preview, microphone denial, different hosts and key replacement.
2. Start, stop and restart a call in one new draft. Reopen it and confirm each
   question precedes its answer. A lost transcript receipt must not repeat work.
3. Ask a general question and a specific lookup. Add a constraint while the agent
   works. Check a single steering receipt, no duplicate pending row, a real
   approval pause and a result that arrives after silence. Repeat with standby on.
4. On Mac, minimize, restore, hide and switch apps with the microphone open,
   then muted. Repeat with a pop-out. Check that the same call stays active,
   mute persists and hanging up ends the track.
5. Check zero video on start, then turn on camera once. Deny permission and
   retry. Use a generated color card. Switch sources and end sharing from both
   the app and OS. Check actual track shutdown at hangup. Test camera flip, lock and unlock on iPhone. Verify that audio
   continues, the camera stops, and the Live Activity clears on hang-up. Confirm the current build hides Share screen.
   When provisioned for Screen Recording on iOS 27, cancel the system picker,
   share an innocuous image in another app, rotate the device and test the
   system stop control there. Verify mute persists, no system audio is sent,
   the mic shuts down and the next call starts with no sharing. Repeat with a
   pending app update. Inspect recent context after a model change and `/clear`.
