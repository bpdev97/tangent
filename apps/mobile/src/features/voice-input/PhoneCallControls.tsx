/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls. */
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { LivePhase } from "@t3tools/client-runtime/tangentLive";
import { AppText } from "../../components/ui/AppText";
import { SymbolView as SystemSymbol, type SFSymbol } from "expo-symbols";
import { withUniwind } from "uniwind";
import { Sheet } from "../../components/ui/Sheet";
import {
  cameraConstraints,
  phoneRtc,
  isSharingScreen,
  type PhoneVideoState,
  type PhoneAudio,
} from "./tangentRtc";
// This call panel is exclusive to iOS, including its call-specific SF Symbols.
const SymbolView = withUniwind(SystemSymbol);

function IconButton({
  accessibilityLabel,
  icon,
  onPress,
  disabled,
  variant,
}: {
  accessibilityLabel: string;
  icon: SFSymbol;
  onPress(): void;
  disabled?: boolean;
  variant: "danger" | "primary" | "tonal";
}) {
  const danger = variant === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      className={
        "size-12 items-center justify-center rounded-full active:opacity-70 " +
        (danger ? "bg-danger" : variant === "primary" ? "bg-primary" : "bg-secondary")
      }
    >
      <SymbolView
        name={icon}
        size={21}
        tintColorClassName={
          danger
            ? "accent-danger-foreground"
            : variant === "primary"
              ? "accent-primary-foreground"
              : "accent-foreground"
        }
      />
    </Pressable>
  );
}

function CameraPreview({ state }: { state: Extract<PhoneVideoState, { phase: "sharing" }> }) {
  const track = state.stream.getVideoTracks()[0];
  const [front, setFront] = useState(track?.getSettings().facingMode === "user");
  const [flipping, setFlipping] = useState(false);
  const [failed, setFailed] = useState(false);
  const RTCView = phoneRtc()?.rtc.RTCView;
  if (!RTCView || !track) return null;
  const flip = async () => {
    if (flipping) return;
    setFlipping(true);
    setFailed(false);
    try {
      await track.applyConstraints(cameraConstraints(!front));
      const current = track.getSettings().facingMode === "user";
      if (front === current) setFailed(true);
      setFront(current);
    } catch {
      setFailed(true);
    }
    setFlipping(false);
  };
  return (
    <>
      <View
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-black"
        style={{ aspectRatio: 16 / 9 }}
      >
        <RTCView
          style={{ flex: 1 }}
          streamURL={state.stream.toURL()}
          objectFit="contain"
          mirror={front}
        />
        <View className="absolute bottom-2 right-2">
          <IconButton
            accessibilityLabel="Flip camera"
            icon="camera.rotate"
            variant="tonal"
            disabled={flipping}
            onPress={() => void flip()}
          />
        </View>
      </View>
      {failed && (
        <AppText className="text-sm text-muted-foreground">Couldn’t switch cameras.</AppText>
      )}
    </>
  );
}

function ShareAction({ icon, label, onPress }: { icon: SFSymbol; label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      className="min-h-12 min-w-32 grow flex-row items-center justify-center gap-2 rounded-2xl bg-secondary px-4 py-3 active:opacity-70"
      onPress={onPress}
    >
      <SymbolView name={icon} size={19} tintColorClassName="accent-foreground" />
      <AppText className="shrink text-center font-medium">{label}</AppText>
    </Pressable>
  );
}

function videoStatus(video: PhoneVideoState) {
  switch (video.phase) {
    case "error":
      return video.message;
    case "unavailable":
      return "Video is unavailable on this connection. Voice is still on.";
    case "requesting":
      return video.source === "screen"
        ? "Choose what to share in the iOS picker…"
        : "Waiting for camera access…";
    case "sharing":
    case "off":
      return null;
  }
}

export function PhoneCallControls({
  phase,
  standby,
  onEnd,
  audio,
  video,
}: {
  phase: LivePhase;
  standby: boolean;
  onEnd: () => void;
  audio: PhoneAudio | null;
  video: PhoneVideoState;
}) {
  const [show, setShow] = useState(false);
  const [muted, setMuted] = useState(false);
  const connected = phase === "live" || phase === "working";
  const sharing = video.phase === "sharing";
  const screen = isSharingScreen(video);
  const status = videoStatus(video);
  const source = screen ? "Screen sharing" : "Camera on";
  const waiting = video.phase === "requesting";
  const label =
    phase === "finishing"
      ? "Saving…"
      : phase === "connecting"
        ? "Connecting…"
        : muted
          ? "Muted"
          : standby
            ? "Standby · speak to resume"
            : phase === "working"
              ? "Working…"
              : "Listening";
  const stop = () => audio?.video?.stop();
  return (
    <View className="flex-row items-center gap-1">
      {audio && connected && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={(sharing ? source + ". " : "") + label + ". Voice and video controls"}
          className={
            screen
              ? "size-11 items-center justify-center rounded-full bg-danger"
              : "size-11 items-center justify-center rounded-full bg-secondary"
          }
          onPress={() => setShow(true)}
        >
          <SymbolView
            name={
              screen
                ? "rectangle.on.rectangle"
                : sharing
                  ? "video.fill"
                  : muted
                    ? "mic.slash.fill"
                    : "waveform"
            }
            size={19}
            tintColorClassName={screen ? "accent-danger-foreground" : "accent-foreground"}
          />
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop live voice"
        className="h-11 flex-row items-center gap-1 px-1"
        onPress={onEnd}
      >
        {(!audio || !connected) && (
          <AppText className="text-xs text-muted-foreground">{label}</AppText>
        )}
        <View className="size-8 items-center justify-center rounded-full bg-danger">
          <SymbolView
            name="phone.down.fill"
            size={17}
            tintColorClassName="accent-danger-foreground"
          />
        </View>
      </Pressable>
      {show && audio && connected && (
        <Sheet
          title="Voice call"
          onClose={() => {
            if (!screen) stop();
            setShow(false);
          }}
        >
          <ScrollView contentInsetAdjustmentBehavior="automatic">
            <View className="items-center gap-4 p-5">
              <View className="flex-row items-center gap-2">
                <View
                  className={
                    sharing ? "size-2 rounded-full bg-danger" : "size-2 rounded-full bg-foreground"
                  }
                />
                <AppText className="font-medium">
                  {sharing ? source + " · " + label : label}
                </AppText>
              </View>
              {sharing && video.source === "camera" && <CameraPreview state={video} />}
              {status && (
                <AppText className="max-w-sm text-center text-sm text-muted-foreground">
                  {status}
                </AppText>
              )}
              {video.phase !== "unavailable" && (
                <View className="w-full max-w-sm flex-row flex-wrap justify-center gap-2">
                  {sharing || waiting ? (
                    <ShareAction
                      icon={waiting ? "xmark" : "stop.fill"}
                      label={waiting ? "Cancel" : "Stop sharing"}
                      onPress={stop}
                    />
                  ) : (
                    <>
                      <ShareAction
                        icon="video"
                        label="Share camera"
                        onPress={() => void audio.video?.start("camera")}
                      />
                      {audio.canShareScreen && (
                        <ShareAction
                          icon="rectangle.on.rectangle"
                          label="Share screen"
                          onPress={() => void audio.video?.start("screen")}
                        />
                      )}
                    </>
                  )}
                </View>
              )}
              <View className="flex-row items-center justify-center gap-8">
                <IconButton
                  variant={muted ? "primary" : "tonal"}
                  icon={muted ? "mic.slash.fill" : "mic.fill"}
                  accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
                  onPress={() => {
                    audio.mute(!muted);
                    setMuted(!muted);
                  }}
                />
                <IconButton
                  icon="phone.down.fill"
                  accessibilityLabel="End call"
                  variant="danger"
                  onPress={onEnd}
                />
              </View>
            </View>
          </ScrollView>
        </Sheet>
      )}
    </View>
  );
}
