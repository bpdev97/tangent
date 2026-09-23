/* oxlint-disable t3code/no-untranslated-copy -- Tangent fork copy stays English; see FORK.md. */
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PERSONAL_PUSH_QUIET_MINUTES_OPTIONS,
  PERSONAL_PUSH_MIN_PASSWORD_LENGTH,
  personalRelayIssue,
  PERSONAL_PUSH_RELAY_PASSWORD_REDACTED,
  type PersonalPushRelaySettings,
  type PersonalPushRelayTestResult,
} from "@t3tools/contracts/personalPush";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings } from "./useScopedSettings";

// Tangent(FORK-PUSH-001): relay URL and password for the self-hosted push
// relay. The password is write-only: the server keeps it in its secret store
// and only reports whether one is saved.

function describeQuietMinutes(minutes: number): string {
  if (minutes === 0) return "Off";
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

function describeTestFailure(result: PersonalPushRelayTestResult): string {
  switch (result.failure) {
    case "not_configured":
      return "Save both the relay URL and password first.";
    case "unauthorized":
      return "The relay rejected the saved password.";
    case "unreachable":
      return "The relay could not be reached from this server.";
    default:
      return `The relay returned an unexpected response${result.status ? ` (${result.status})` : ""}.`;
  }
}

export function PersonalPushRelaySettingsSection() {
  const { scope, environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const saved = useScopedSettings((settings) => settings.personalPushRelay);
  if (scope.kind === "project" || scope.kind === "checkout") return null;
  if (scope.environmentIds.length !== 1 || environmentId === null)
    return (
      <SettingsSection
        title="iPhone notifications"
        description="Choose one connected environment above to set up its push relay and quiet period."
      >
        {null}
      </SettingsSection>
    );
  // Keyed so the draft resets when the environment or the saved URL changes.
  return (
    <SettingsSection title="iPhone notifications">
      <PersonalPushRelayForm
        key={`${environmentId}:${saved.url}:${Boolean(saved.password)}`}
        environmentId={environmentId}
        saved={saved}
      />
      <PersonalPushQuietRow
        environmentId={environmentId}
        minutes={saved.quietAfterDesktopActivityMinutes}
      />
    </SettingsSection>
  );
}

function PersonalPushQuietRow({
  environmentId,
  minutes,
}: {
  readonly environmentId: EnvironmentId;
  readonly minutes: number;
}) {
  const searchableSetting = useSearchableSetting();
  const [pending, setPending] = useState(false);
  const persistServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const save = async (next: number) => {
    if (pending) return;
    setPending(true);
    const result = await persistServerSettings({
      environmentId,
      input: { patch: { personalPushRelay: { quietAfterDesktopActivityMinutes: next } } },
    });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: "Could not save quiet window",
        description: "The notification settings were not changed.",
      });
    }
  };
  // A hand-edited value outside the presets still shows as itself.
  const options = PERSONAL_PUSH_QUIET_MINUTES_OPTIONS.includes(
    minutes as (typeof PERSONAL_PUSH_QUIET_MINUTES_OPTIONS)[number],
  )
    ? PERSONAL_PUSH_QUIET_MINUTES_OPTIONS
    : [...PERSONAL_PUSH_QUIET_MINUTES_OPTIONS, minutes].toSorted((a, b) => a - b);

  return (
    <SettingsRow
      {...searchableSetting("personal-push-quiet")}
      serverScoped
      settingKeys={["personalPushRelay"]}
      description="Silence completion and failure alerts after using the Mac or web app. Requests for approval or input still come through."
      control={
        <Select
          value={String(minutes)}
          disabled={pending}
          onValueChange={(value) => {
            const next = Number(value);
            if (Number.isInteger(next) && next !== minutes) void save(next);
          }}
        >
          <SelectTrigger size="sm" aria-label="Quiet phone after desktop activity">
            <SelectValue>{(value: string) => describeQuietMinutes(Number(value))}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem key={option} value={String(option)}>
                {describeQuietMinutes(option)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function PersonalPushRelayForm({
  environmentId,
  saved,
}: {
  readonly environmentId: EnvironmentId;
  readonly saved: PersonalPushRelaySettings;
}) {
  const searchableSetting = useSearchableSetting();
  const persistServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const testRelay = useAtomCommand(serverEnvironment.testPersonalPushRelay, {
    reportFailure: false,
  });
  const [url, setUrl] = useState(saved.url);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"saving" | "testing" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const canTest = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const passwordSaved = saved.password === PERSONAL_PUSH_RELAY_PASSWORD_REDACTED;
  const trimmedPassword = password.trim();
  const dirty = url.trim() !== saved.url || trimmedPassword.length > 0;
  const patch = { url: url.trim(), ...(trimmedPassword ? { password: trimmedPassword } : {}) };
  const issue =
    trimmedPassword === PERSONAL_PUSH_RELAY_PASSWORD_REDACTED
      ? "short"
      : personalRelayIssue(saved, patch);
  const draftValid = !issue && !!patch.url && (!!trimmedPassword || passwordSaved);
  const help =
    issue === "url"
      ? "Enter an HTTP or HTTPS address without credentials, a query or a fragment."
      : issue === "destination"
        ? "Enter the password for this new address. The saved password stays with its original server."
        : issue === "short"
          ? `Use at least ${PERSONAL_PUSH_MIN_PASSWORD_LENGTH} characters.`
          : null;

  const save = async () => {
    if (!draftValid || !dirty || busy || confirming) return;
    setBusy("saving");
    const result = await persistServerSettings({
      environmentId,
      input: { patch: { personalPushRelay: patch } },
    });
    setBusy(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: "Could not save push relay",
          description: "The relay settings were not changed.",
        });
      }
      return;
    }
    setPassword("");
    toastManager.add({
      type: "success",
      title: "Push relay saved",
      description: "The relay password is stored in this server's protected secret store.",
    });
  };

  const clear = async () => {
    if (busy || !confirming) return;
    setBusy("saving");
    const result = await persistServerSettings({
      environmentId,
      input: { patch: { personalPushRelay: { url: "", password: "" } } },
    });
    setBusy(null);
    setConfirming(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: "Push relay removed" });
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: "Could not remove push relay",
        description: "The relay settings were not changed.",
      });
    }
  };

  const test = async () => {
    if (!canTest || !passwordSaved || !draftValid || dirty || busy || confirming) return;
    setBusy("testing");
    const result = await testRelay({ environmentId, input: {} });
    setBusy(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: "Could not test push relay",
          description: "The server could not complete the connection test.",
        });
      }
      return;
    }
    if (result.value.ok) {
      toastManager.add({
        type: "success",
        title: "Push relay connected",
        description: `Authenticated with ${result.value.relayUrl}.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: "Push relay test failed",
      description: describeTestFailure(result.value),
    });
  };

  return (
    <SettingsRow
      {...searchableSetting("personal-push-relay")}
      serverScoped
      settingKeys={["personalPushRelay"]}
      description="Send alerts and Live Activity updates through your own relay. The password stays on this host."
      control={
        <div className="flex w-full max-w-md flex-col gap-2">
          <Input
            value={url}
            disabled={!!busy || confirming}
            aria-invalid={dirty && issue === "url"}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://relay.example.com"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Personal push relay URL"
          />
          <Input
            type="password"
            value={password}
            disabled={!!busy || confirming}
            aria-invalid={dirty && (issue === "short" || issue === "destination")}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={
              passwordSaved
                ? "Password saved"
                : `Password (${PERSONAL_PUSH_MIN_PASSWORD_LENGTH}+ characters)`
            }
            autoComplete="new-password"
            spellCheck={false}
            aria-label="Personal push relay password"
          />
          {confirming ? (
            <>
              <p role="status" className="text-xs text-muted-foreground">
                Remove the saved relay address and password from this host?
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={!!busy}
                  onClick={() => void clear()}
                >
                  Remove relay
                </Button>
              </div>
            </>
          ) : (
            <>
              {dirty && help ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {help}
                </p>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                {saved.url || passwordSaved ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => setConfirming(true)}
                  >
                    Remove
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canTest || !passwordSaved || !draftValid || dirty || busy !== null}
                  onClick={() => void test()}
                >
                  {busy === "testing" ? "Testing…" : "Test connection"}
                </Button>
                <Button
                  size="xs"
                  disabled={!draftValid || !dirty || busy !== null}
                  onClick={() => void save()}
                >
                  {busy === "saving" ? "Saving…" : "Save"}
                </Button>
              </div>
            </>
          )}
        </div>
      }
    />
  );
}
