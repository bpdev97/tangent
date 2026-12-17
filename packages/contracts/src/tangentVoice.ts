import * as Schema from "effect/Schema";

const gptLiveVersion = "1.2";
export const gptLiveModel = `gpt-live-${gptLiveVersion}`;
export const liveProviderName = `OpenAI · GPT-Live ${gptLiveVersion}`;
// Explicit on the wire so older hosts never route a call to another provider.
export const LiveProvider = Schema.Literal("openai");
export const liveVoices: ReadonlyArray<string> = [
  "aabha",
  "alloy",
  "ash",
  "bailin",
  "ballad",
  "beacon",
  "bossa",
  "brise",
  "calandria",
  "cedar",
  "cinder",
  "compas",
  "coral",
  "delta",
  "destello",
  "echo",
  "flitz",
  "gleam",
  "halo",
  "harema",
  "hornero",
  "juni",
  "lino",
  "luciernaga",
  "marin",
  "meridian",
  "nader",
  "nira",
  "noeul",
  "nuri",
  "orkun",
  "pearl",
  "quartz",
  "ripple",
  "sage",
  "sandeul",
  "senda",
  "shida",
  "shimmer",
  "sillage",
  "stone",
  "tanyang",
  "tempo",
  "verse",
  "vesper",
  "willow",
  "yaz",
  "yomna",
];

export const liveControls = {
  timing: {
    title: "Reply timing",
    help: "How long to let you pause before replying.",
    choices: { low: "Patient", medium: "Balanced", high: "Quick" },
    initial: "medium",
  },
  idle: {
    title: "Automatic standby",
    help: "Standby costs less. You may need to speak to hear results that arrived while idle.",
    choices: {
      "0": "Stay active",
      "5": "5 seconds",
      "10": "10 seconds",
      "30": "30 seconds",
      "60": "1 minute",
    },
    initial: "0",
  },
  wake: {
    title: "Wake sensitivity",
    help: "Use a lower sensitivity if background noise wakes the call.",
    choices: { "0.35": "More sensitive", "0.5": "Balanced", "0.7": "Less sensitive" },
    initial: "0.5",
  },
  acknowledgment: {
    title: "Acknowledgment delay",
    help: "How long to wait before acknowledging a request while work continues.",
    choices: {
      "0": "Immediate",
      "200": "200 ms",
      "400": "400 ms",
      "600": "600 ms",
      "800": "800 ms",
    },
    initial: "0",
  },
  style: {
    title: "Spoken replies",
    help: "Ask for shorter answers or more explanation. Written replies stay the same.",
    choices: { brief: "Brief", natural: "Natural", detailed: "Detailed" },
    initial: "natural",
  },
  pace: {
    title: "Speaking pace",
    help: "Ask the voice to speak more slowly or quickly.",
    choices: { calm: "Unhurried", natural: "Natural", brisk: "Brisk" },
    initial: "natural",
  },
} as const;
export type LiveControl = keyof typeof liveControls;
export const liveControlIds = Object.keys(liveControls) as LiveControl[];
export const LiveTuning = Schema.Record(Schema.String, Schema.String);
export type LiveTuning = Readonly<Record<LiveControl, string>>;

// Older profiles and the signaling query use the same allowlist. Only
// these choices can reach a paid session.
export function resolveLiveTuning(input?: unknown): LiveTuning {
  const tuning = {} as Record<LiveControl, string>;
  for (const name of liveControlIds) {
    const { choices, initial } = liveControls[name];
    const value =
      input && typeof input === "object" && Object.hasOwn(input, name)
        ? (input as Record<string, unknown>)[name]
        : undefined;
    tuning[name] = typeof value === "string" && Object.hasOwn(choices, value) ? value : initial;
  }
  return tuning;
}
export function liveChoice(prefs?: {
  tangentLiveVoice?: string;
  tangentLiveTuning?: typeof LiveTuning.Type;
}) {
  const voice = prefs?.tangentLiveVoice;
  return {
    voice: voice && liveVoices.includes(voice) ? voice : "marin",
    tuning: resolveLiveTuning(prefs?.tangentLiveTuning),
  };
}
export const LiveKeyInput = Schema.Struct({
  provider: LiveProvider,
  change: Schema.Union([
    Schema.Literal("status"),
    Schema.Literal("remove"),
    Schema.Struct({ key: Schema.RedactedFromValue(Schema.String) }),
  ]),
});
export type LiveKeyInput = typeof LiveKeyInput.Type;
