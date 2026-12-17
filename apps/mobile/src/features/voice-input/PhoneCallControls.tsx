/* oxlint-disable t3code/no-untranslated-copy -- Personal voice controls. */
import { useEffect } from "react";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { Pressable, View } from "react-native";
import type { LivePhase } from "@t3tools/client-runtime/tangentLive";
import { AppText } from "../../components/ui/AppText";
import { SymbolView as SystemSymbol, type SFSymbol } from "expo-symbols";
import { withUniwind } from "uniwind";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import { isSharingScreen, type PhoneVideoState, type PhoneAudio } from "./tangentRtc";
// This call panel is exclusive to iOS, including its call-specific SF Symbols.
const SymbolView = withUniwind(SystemSymbol);

export function CallButton({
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
  variant: "danger" | "primary" | "tonal" | "overlay" | "muted";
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
            ? "w-[44px] bg-primary"
            : variant === "overlay"
              ? "w-[44px] bg-black/50"
              : variant === "muted"
                ? "w-[44px] bg-amber-400"
                : "w-[44px] bg-foreground/7")
      }
    >
      <SymbolView
        name={icon}
        size={20}
        tintColorClassName={
          danger || variant === "overlay"
            ? "accent-white"
            : variant === "muted"
              ? "accent-black"
              : variant === "primary"
                ? "accent-primary-foreground"
                : "accent-foreground"
        }
      />
    </Pressable>
  );
}

const levels = [0, 1, 2, 3, 4, 5, 6];

function MeterBar({ samples, index }: { samples: SharedValue<number[]>; index: number }) {
  const style = useAnimatedStyle(() => ({
    transform: [
      { scaleY: withTiming(0.13 + 0.87 * (samples.get()[index] ?? 0), { duration: 100 }) },
    ],
  }));
  return <Animated.View className="h-[22px] w-[3px] rounded-full bg-primary" style={style} />;
}

function InputMeter({ audio }: { audio: PhoneAudio }) {
  const active = useAppActive();
  const reduced = useReduceMotionEnabled();
  const samples = useSharedValue(levels.map(() => 0));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll only the live WebRTC microphone sender while visible.
  useEffect(() => {
    if (!active || reduced) return;
    let stopped = false;
    let history = levels.map(() => 0);
    let timer: ReturnType<typeof setTimeout>;
    const sample = async () => {
      const value = await audio.inputLevel().catch(() => 0);
      if (stopped) return;
      const next = value < 0.008 ? 0 : Math.min(1, Math.sqrt(value * 4));
      if (next || history.some(Boolean)) {
        history = [...history.slice(1), next];
        samples.set(history);
      }
      timer = setTimeout(() => void sample(), 110);
    };
    void sample();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [audio, samples, active, reduced]);
  if (!active || reduced)
    return (
      <SymbolView
        name="waveform"
        size={21}
        tintColorClassName="accent-primary-text"
        accessible={false}
      />
    );
  return (
    <View className="flex-row items-center gap-0.5" accessibilityElementsHidden>
      {levels.map((index) => (
        <MeterBar key={index} samples={samples} index={index} />
      ))}
    </View>
  );
}

function CallDuration({ start }: { start: number }) {
  const now = useVisibleSecondClock(true);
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
  muted,
  onMute,
  startedAt,
  keyboard,
}: {
  keyboard?: { typing: boolean; toggle(): void };
  muted: boolean;
  onMute: (value: boolean) => void;
  startedAt: number;
  phase: LivePhase;
  standby: boolean;
  onEnd: () => void;
  audio: PhoneAudio | null;
  video: PhoneVideoState;
}) {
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
    <View className="mx-1 gap-1">
      {connected && video.phase === "error" && (
        <AppText accessibilityRole="alert" className="px-4 pt-1 text-sm text-danger-foreground">
          {video.message}
        </AppText>
      )}
      <View className="flex-row items-center gap-1.5 px-0.5 py-0.5">
        {audio && connected && (
          <>
            <CallButton
              variant={muted ? "muted" : "tonal"}
              icon={muted ? "mic.slash.fill" : "mic.fill"}
              accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
              onPress={() => onMute(!muted)}
            />
            {audio.video &&
              (sharing || waiting ? (
                <CallButton
                  variant="primary"
                  icon={waiting ? "xmark" : screen ? "rectangle.on.rectangle" : "video.fill"}
                  accessibilityLabel={
                    waiting ? "Cancel sharing" : screen ? "Stop sharing screen" : "Turn off camera"
                  }
                  onPress={() => audio.video?.stop()}
                />
              ) : (
                <>
                  <CallButton
                    variant="tonal"
                    icon="video"
                    accessibilityLabel="Turn on camera"
                    onPress={() => void audio.video?.start("camera")}
                  />
                  {audio.canShareScreen && (
                    <CallButton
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
        {keyboard && phase !== "finishing" && (
          <CallButton
            variant={keyboard.typing ? "primary" : "tonal"}
            icon={keyboard.typing ? "keyboard.chevron.compact.down" : "keyboard"}
            accessibilityLabel={keyboard.typing ? "Hide keyboard" : "Type a message"}
            onPress={keyboard.toggle}
          />
        )}
        <View className="min-w-0 flex-1 flex-row items-center justify-center gap-2">
          {connected && audio && !muted && !standby && <InputMeter audio={audio} />}
          <View className="min-w-0 shrink">
            <AppText
              numberOfLines={1}
              adjustsFontSizeToFit
              accessibilityLiveRegion="polite"
              className="font-t3-semibold text-sm"
            >
              {label}
            </AppText>
            {connected && <CallDuration start={startedAt} />}
          </View>
        </View>
        {phase !== "finishing" && (
          <CallButton
            icon="phone.down.fill"
            variant="danger"
            accessibilityLabel="End call"
            onPress={onEnd}
          />
        )}
      </View>
      {keyboard?.typing && <View className="mx-3 mb-1 h-px bg-separator" />}
    </View>
  );
}
