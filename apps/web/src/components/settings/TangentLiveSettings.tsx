/* oxlint-disable t3code/no-untranslated-copy -- Personal Live controls use English outside upstream catalogs. */
import { liveProviderName } from "@t3tools/contracts/tangentVoice";
import { LiveProviderSettings } from "./LiveProviderSettings";
import { useSearchableSetting } from "./settingsSearch";
import { useState } from "react";
import { Volume2Icon } from "lucide-react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { testLiveSpeaker } from "../chat/tangentAudio";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function TangentLiveSettings() {
  const setting = useSearchableSetting();
  const settings = useClientSettings();
  const enabled = settings.tangentLiveEnabled !== false;
  const [speaker, setSpeaker] = useState<"idle" | "playing" | "ended" | "failed">("idle");
  async function test() {
    setSpeaker("playing");
    try {
      await testLiveSpeaker();
      setSpeaker("ended");
    } catch {
      setSpeaker("failed");
    }
  }
  return (
    <>
      <SettingsSection id="voice-live" title="Voice conversations">
        <SettingsRow
          {...setting("tangent-live-voice")}
          devicePreference
          title="Voice calls"
          description={liveProviderName + " · Click the waveform or hold the mic."}
          control={
            <Switch
              aria-label="Voice calls"
              checked={enabled}
              onCheckedChange={(tangentLiveEnabled) =>
                void updateClientSettings({ tangentLiveEnabled })
              }
            />
          }
        />
        <LiveProviderSettings />
        <SettingsRow
          devicePreference
          title="Speak replies to typed messages"
          description="Read a short summary of replies while you’re on a call."
          control={
            <Switch
              aria-label="Speak replies to typed messages"
              disabled={!enabled}
              checked={settings.tangentSpeakTyped !== false}
              onCheckedChange={(tangentSpeakTyped) =>
                void updateClientSettings({ tangentSpeakTyped })
              }
            />
          }
        />
        <SettingsRow
          title="Speaker"
          description={
            <span role="status">
              {speaker === "failed"
                ? "Playback failed. Check your system audio output, then try again."
                : speaker === "ended"
                  ? "Didn’t hear both tones? Check your output device and volume."
                  : "Play two test tones."}
            </span>
          }
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={speaker === "playing"}
              onClick={() => void test()}
            >
              <Volume2Icon size={15} />
              {speaker === "playing" ? "Playing…" : "Test speaker"}
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}
