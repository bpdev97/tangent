/* oxlint-disable t3code/no-untranslated-copy -- Personal Live controls use English outside upstream catalogs. */
import { useRef, useState, useEffect } from "react";
import { ScrollView, AppState } from "react-native";
import * as Option from "effect/Option";
import {
  liveChoice,
  liveProviderName,
  liveControlIds,
  liveControls,
  resolveLiveTuning,
  type LiveControl,
  liveVoices,
} from "@t3tools/contracts/tangentVoice";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { getEnvironmentSpeechStreamUrl } from "@t3tools/client-runtime/voice-input";
import { useEnvironments } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Sheet } from "../../components/ui/Sheet";
import { runSpeech } from "../voice-input/voiceDestination";
import { previewLiveVoice } from "../voice-input/tangentAudio";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

export function TangentLiveSettings() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const settings = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const disabled = !settings || preferences.waiting;
  const enabled = settings?.tangentLiveEnabled !== false;
  const choice = liveChoice(settings);
  const [picker, setPicker] = useState<LiveControl | "voice" | "host" | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const { tuning } = choice;
  const stop = useRef<(() => void) | undefined>(undefined);
  const control = (key: LiveControl) => {
    const config = liveControls[key];
    const options: Record<string, string> = config.choices;
    return (
      <ListActionRow
        key={key}
        label={config.title}
        description={options[tuning[key]]}
        disabled={disabled}
        onPress={() => {
          stop.current?.();
          setPicker(key);
        }}
      />
    );
  };
  const { environments } = useEnvironments();
  const [target, setTarget] = useState<EnvironmentId | null>(null);
  const host = environments.find((e) => e.environmentId === target) ?? environments[0];
  const connection = Option.getOrNull(usePreparedConnection(host?.environmentId ?? null));
  const [state, setState] = useState<"connecting" | "playing" | "idle" | "error">("idle");
  const playing = state === "connecting" || state === "playing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the preview socket and output on exit or background.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") stop.current?.();
    });
    return () => {
      stop.current?.();
      sub.remove();
    };
  }, []);
  const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  return (
    <>
      <SettingsSection
        title="Voice conversations"
        footer={liveProviderName + " · Manage keys on desktop."}
      >
        <SettingsSwitchRow
          label="Voice calls"
          subtitle="Tap the mic to dictate. Hold it to start a voice call."
          value={enabled}
          disabled={disabled}
          onValueChange={(tangentLiveEnabled) => void save({ tangentLiveEnabled })}
        />
        <ListActionRow
          label="Conversation voice"
          description={title(choice.voice)}
          disabled={disabled}
          onPress={() => {
            stop.current?.();
            setPicker("voice");
          }}
        />
        {environments.length > 1 && (
          <ListActionRow
            label="Preview host"
            description={host?.label ?? ""}
            onPress={() => {
              stop.current?.();
              setPicker("host");
            }}
          />
        )}
        <ListActionRow
          label={playing ? "Stop preview" : "Preview voice"}
          disabled={!connection && !playing}
          description={
            state === "error"
              ? "Check the host key and model access."
              : state === "connecting"
                ? "Connecting…"
                : "Play a short sample."
          }
          onPress={() => {
            if (playing) return stop.current?.();
            if (connection)
              stop.current = previewLiveVoice(
                () => runSpeech(getEnvironmentSpeechStreamUrl(connection)),
                choice.voice,
                setState,
              );
          }}
        />
        <SettingsSwitchRow
          label="Speak replies to typed messages"
          subtitle="Read a short summary of replies during a call."
          value={settings?.tangentSpeakTyped !== false}
          disabled={!enabled || disabled}
          onValueChange={(tangentSpeakTyped) => void save({ tangentSpeakTyped })}
        />
      </SettingsSection>
      <SettingsSection
        title="Conversation"
        footer={tuning.idle === "0" ? "Tuning applies on your next call." : liveControls.idle.help}
      >
        {control("timing")}
        {control("idle")}
        {tuning.idle !== "0" && control("wake")}
        <ListActionRow
          label={advanced ? "Hide advanced voice controls" : "Advanced voice controls"}
          onPress={() => setAdvanced(!advanced)}
        />
        {advanced && (
          <>
            {control("pace")}
            {control("style")}
            {control("acknowledgment")}
          </>
        )}
        {liveControlIds.some((k) => tuning[k] !== liveControls[k].initial) && (
          <ListActionRow
            label="Reset tuning"
            disabled={disabled}
            onPress={() => void save({ tangentLiveTuning: resolveLiveTuning() })}
          />
        )}
      </SettingsSection>
      {picker && (
        <Sheet
          title={
            picker === "voice"
              ? "Conversation voice"
              : picker === "host"
                ? "Preview host"
                : liveControls[picker].title
          }
          onClose={() => setPicker(null)}
        >
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="px-5 pt-2 pb-8"
          >
            <SettingsSection
              footer={
                picker === "voice" || picker === "host" ? undefined : liveControls[picker].help
              }
            >
              {picker !== "host" && picker !== "voice"
                ? Object.entries(liveControls[picker].choices).map(([id, label]) => (
                    <ListChoiceRow
                      key={id}
                      label={label}
                      selected={id === tuning[picker]}
                      onPress={() => {
                        void save({ tangentLiveTuning: { ...tuning, [picker]: id } });
                        setPicker(null);
                      }}
                    />
                  ))
                : picker === "host"
                  ? environments.map((e) => (
                      <ListChoiceRow
                        key={e.environmentId}
                        label={e.label}
                        selected={e === host}
                        onPress={() => {
                          setTarget(e.environmentId);
                          setPicker(null);
                        }}
                      />
                    ))
                  : liveVoices.map((v) => (
                      <ListChoiceRow
                        key={v}
                        label={title(v)}
                        selected={v === choice.voice}
                        onPress={() => {
                          void save({ tangentLiveVoice: v });
                          setPicker(null);
                        }}
                      />
                    ))}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      )}
    </>
  );
}
