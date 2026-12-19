/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls. */
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { LivePhase } from "@t3tools/client-runtime/tangentLive";
import { AppText } from "../../components/ui/AppText";
import { SymbolView as SystemSymbol, type SFSymbol } from "expo-symbols";
import { withUniwind } from "uniwind";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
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
  variant: "danger" | "primary" | "tonal" | "flip";
}) {
  const danger = variant === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={
        "h-[44px] items-center justify-center rounded-full active:opacity-70 " +
        (danger
          ? "w-[56px] bg-red-600"
          : variant === "primary"
            ? "w-[44px] bg-prominent-action"
            : variant === "flip"
              ? "w-[44px] bg-card"
              : "w-[44px] bg-foreground/7")
      }
    >
      <SymbolView
        name={icon}
        size={20}
        tintColorClassName={
          danger
            ? "accent-white"
            : variant === "primary"
              ? "accent-prominent-action-foreground"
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
      <View className="mx-2 mt-1 h-40 overflow-hidden rounded-2xl bg-black">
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
            variant="flip"
            disabled={flipping}
            onPress={() => void flip()}
          />
        </View>
      </View>
      {failed && (
        <AppText className="px-4 pt-1 text-sm text-foreground-muted">
          Couldn’t switch cameras.
        </AppText>
      )}
    </>
  );
}

function CallDuration() {
  const now = useVisibleSecondClock(true);
  const [start] = useState(now);
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  return (
    <AppText className="text-xs tabular-nums text-foreground-muted">
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
    </AppText>
  );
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
  const [muted, setMuted] = useState(false);
  const connected = phase === "live" || phase === "working";
  const screen = isSharingScreen(video);
  const sharing = video.phase === "sharing";
  const waiting = video.phase === "requesting";
  const label =
    phase === "finishing"
      ? "Saving…"
      : !connected
        ? "Connecting…"
        : muted
          ? "Muted"
          : standby
            ? "Standby"
            : phase === "working"
              ? "Working"
              : "Live";
  return (
    <View className="mx-1 mb-1 gap-1">
      {connected && video.phase === "sharing" && video.source === "camera" && (
        <CameraPreview state={video} />
      )}
      {connected && video.phase === "error" && (
        <AppText accessibilityRole="alert" className="px-4 pt-1 text-sm text-danger-foreground">
          {video.message}
        </AppText>
      )}
      <View className="flex-row items-center gap-2 py-1.5 pl-3 pr-1.5">
        <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
          <SymbolView
            name="waveform"
            accessible={false}
            size={23}
            weight="semibold"
            tintColorClassName={
              muted || standby || !connected ? "accent-icon-muted" : "accent-primary-text"
            }
          />
          <View className="min-w-0 shrink">
            <AppText accessibilityLiveRegion="polite" className="font-t3-semibold text-sm">
              {label}
            </AppText>
            {connected && <CallDuration />}
          </View>
        </View>
        {audio && connected && (
          <>
            <IconButton
              variant={muted ? "primary" : "tonal"}
              icon={muted ? "mic.slash.fill" : "mic.fill"}
              accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
              onPress={() => {
                audio.mute(!muted);
                setMuted(!muted);
              }}
            />
            {audio.video &&
              (sharing || waiting ? (
                <IconButton
                  variant="primary"
                  icon={waiting ? "xmark" : screen ? "rectangle.on.rectangle" : "video.fill"}
                  accessibilityLabel={
                    waiting ? "Cancel sharing" : screen ? "Stop sharing screen" : "Turn off camera"
                  }
                  onPress={() => audio.video?.stop()}
                />
              ) : (
                <>
                  <IconButton
                    variant="tonal"
                    icon="video"
                    accessibilityLabel="Turn on camera"
                    onPress={() => void audio.video?.start("camera")}
                  />
                  {audio.canShareScreen && (
                    <IconButton
                      variant="tonal"
                      icon="rectangle.on.rectangle"
                      accessibilityLabel="Share screen"
                      onPress={() => void audio.video?.start("screen")}
                    />
                  )}
                </>
              ))}
          </>
        )}
        {phase !== "finishing" && (
          <IconButton
            icon="phone.down.fill"
            variant="danger"
            accessibilityLabel="End call"
            onPress={onEnd}
          />
        )}
      </View>
      <View className="mx-3 h-px bg-separator" />
    </View>
  );
}
