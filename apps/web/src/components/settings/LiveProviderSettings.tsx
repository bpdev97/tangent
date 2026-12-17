/* oxlint-disable t3code/no-untranslated-copy -- Personal Live controls outside upstream catalogs. */
import { useEffect, useRef, useState } from "react";
import * as Redacted from "effect/Redacted";
import * as Option from "effect/Option";
import { ChevronDownIcon, PlayIcon, SquareIcon, LoaderCircleIcon } from "lucide-react";
import { AuthSettingsWriteScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import {
  liveChoice,
  liveControls,
  liveControlIds,
  resolveLiveTuning,
  type LiveControl,
  liveVoices,
  type LiveKeyInput,
} from "@t3tools/contracts/tangentVoice";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { getEnvironmentSpeechStreamUrl } from "@t3tools/client-runtime/voice-input";
import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { usePreparedConnection, useEnvironmentScope } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useAtomCommand } from "../../state/use-atom-command";
import { serverEnvironment } from "../../state/server";
import { previewRtc } from "../chat/tangentRtcAudio";
import { Button } from "../ui/button";
import { Select, SelectTrigger, SelectValue, SelectItem, SelectPopup } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { SecretInput } from "./SecretInput";
import { useOptionalSettingsScope } from "./SettingsScopeContext";

const voiceName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
function Picker({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: Record<string, string>;
  onChange: (id: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v && Object.hasOwn(items, v)) onChange(v);
      }}
    >
      <SelectTrigger className="w-auto" size="sm" aria-label={label}>
        <SelectValue>{items[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {Object.entries(items).map(([id, name]) => (
          <SelectItem key={id} value={id}>
            {name}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
export function LiveProviderSettings() {
  const choice = useClientSettings(liveChoice);
  const { voice, tuning } = choice;
  const [advanced, setAdvanced] = useState(false);
  const control = (name: LiveControl) => {
    const { title, help, choices } = liveControls[name];
    return (
      <SettingsRow
        key={name}
        devicePreference
        title={title}
        description={help}
        control={
          <Picker
            label={title}
            items={choices}
            value={tuning[name]}
            onChange={(id) =>
              void updateClientSettings({ tangentLiveTuning: { ...tuning, [name]: id } })
            }
          />
        }
      />
    );
  };
  const customized = liveControlIds.some((key) => tuning[key] !== liveControls[key].initial);
  const scope = useOptionalSettingsScope();
  const host =
    scope?.environment ??
    (scope?.connectedEnvironments.length === 1 ? scope.connectedEnvironments[0] : undefined);
  return (
    <>
      {host ? (
        <KeyRow key={host.environmentId} environmentId={host.environmentId} label={host.label} />
      ) : (
        <SettingsRow
          title="API key"
          description="Choose a connected environment above to manage its key and preview voices."
        />
      )}
      <SettingsRow
        devicePreference
        title="Conversation voice"
        description="Listen to a sample of the selected voice."
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Picker
              label="Conversation voice"
              value={voice}
              items={Object.fromEntries(liveVoices.map((id) => [id, voiceName(id)]))}
              onChange={(id) => void updateClientSettings({ tangentLiveVoice: id })}
            />
            <Preview
              key={host?.environmentId + ":" + voice}
              environmentId={host?.environmentId ?? null}

              voice={voice}
            />
          </div>
        }
      />
      {control("timing")}
      {control("idle")}
      {tuning.idle !== "0" && control("wake")}
      <SettingsRow
        title="Advanced voice controls"
        description="Adjust speaking pace, detail and acknowledgments for your next call."
        control={
          <div className="flex items-center gap-2">
            {customized && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void updateClientSettings({ tangentLiveTuning: resolveLiveTuning() })
                }
              >
                Reset tuning
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-label="Advanced voice controls"
              aria-expanded={advanced}
              onClick={() => setAdvanced((value) => !value)}
            >
              {advanced ? "Hide" : "Show"}
              <ChevronDownIcon size={14} className={advanced ? "rotate-180" : ""} />
            </Button>
          </div>
        }
      />
      {advanced && (
        <>
          {control("pace")}
          {control("style")}
          {control("acknowledgment")}
        </>
      )}
    </>
  );
}
function Preview({ environmentId, voice }: { environmentId: EnvironmentId | null; voice: string }) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const [state, set] = useState<"idle" | "connecting" | "playing" | "error">("idle");
  const stop = useRef<(() => void) | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop the paid preview on navigation or selection change.
  useEffect(() => () => stop.current?.(), []);
  const busy = state === "connecting" || state === "playing";
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="outline"
        disabled={!prepared}
        onClick={() => {
          if (busy) return stop.current?.();
          if (!prepared) return;
          const ticket = () => runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(prepared));
          stop.current = previewRtc(ticket, voice, set);
        }}
      >
        {state === "connecting" ? (
          <LoaderCircleIcon className="motion-safe:animate-spin" size={14} />
        ) : busy ? (
          <SquareIcon size={14} />
        ) : (
          <PlayIcon size={14} />
        )}
        {busy ? "Stop preview" : "Preview voice"}
      </Button>
      {state === "error" && (
        <span role="alert" className="max-w-52 text-xs text-destructive">
          Preview failed. Check the host key and model access.
        </span>
      )}
    </div>
  );
}
function KeyRow({ environmentId, label }: { environmentId: EnvironmentId; label: string }) {
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const command = useAtomCommand(serverEnvironment.tangentLiveKey, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("checking");
  const [remove, setRemove] = useState(false);
  const name = "OpenAI";
  const allowed = write && manage;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read only the presence of the credential on this host.
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    void command(
      { environmentId, input: { provider: "openai", change: "status" } },
      { signal: controller.signal },
    ).then((r) => {
      if (!controller.signal.aborted) setStatus(r._tag === "Success" ? r.value : "error");
    });
    return () => controller.abort();
  }, [allowed, command, environmentId]);
  async function save(change: LiveKeyInput["change"]) {
    setRemove(false);
    setStatus("saving");
    const result = await command({ environmentId, input: { provider: "openai", change } });
    setDraft("");
    setStatus(result._tag === "Success" ? result.value : "error");
  }
  const configured = status === "configured";
  const busy = status === "checking" || status === "saving";
  return (
    <SettingsRow
      title={name + " API key"}
      description={
        "Managed on " +
        label +
        " for authorized devices. " +
        (!allowed
          ? "Only host administrators can change this key."
          : configured
            ? "Key saved."
            : status === "invalid"
              ? "Enter a valid " + name + " key."
              : status === "error"
                ? "Couldn’t access the host key."
                : status === "missing"
                  ? "No key saved."
                  : "")
      }
      control={
        allowed && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {remove ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setRemove(false)}>
                  Cancel
                </Button>
                <Button size="sm" variant="destructive" onClick={() => void save("remove")}>
                  Remove from host
                </Button>
              </>
            ) : (
              <>
                <SecretInput
                  className="w-44"
                  aria-label={name + " API key"}
                  value={draft}
                  disabled={busy}
                  placeholder={configured ? "Replace key…" : "sk-…"}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !draft.trim()}
                  onClick={() => void save({ key: Redacted.make(draft.trim()) })}
                >
                  {status === "saving" ? "Saving…" : "Save key"}
                </Button>
                {configured && !draft && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemove(true)}>
                    Remove
                  </Button>
                )}
              </>
            )}
          </div>
        )
      }
    />
  );
}
