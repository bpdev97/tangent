import { Button, HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  activityBackgroundTint,
  background,
  buttonStyle,
  clipShape,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  padding,
  resizable,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityComponent } from "expo-widgets";

type CallStatus = { startedAt: number; muted: boolean; title: string };
const voiceLayout: LiveActivityComponent<CallStatus> = (props, environment) => {
  "widget";
  const stale = environment.isStale;
  const color = stale ? "#99999E" : props.muted ? "#FF9F0A" : "#30D158";
  const icon = (size: number) => (
    <HStack modifiers={[frame({ width: size, height: size }), foregroundStyle(color)]}>
      <Image
        systemName={stale ? "phone.down.fill" : props.muted ? "mic.slash.fill" : "waveform"}
        modifiers={[resizable()]}
      />
    </HStack>
  );
  const status = stale ? "Check call" : props.muted ? "Muted" : "Voice call";
  const timer = (size: number) =>
    stale ? null : (
      <Text
        timerInterval={{
          lower: new Date(props.startedAt),
          upper: new Date(props.startedAt + 30 * 60 * 1000),
        }}
        countsDown={false}
        modifiers={[
          font({ size, weight: "semibold" }),
          monospacedDigit(),
          foregroundStyle(color),
          lineLimit(1),
          minimumScaleFactor(0.65),
        ]}
      />
    );
  const control = (end: boolean) => (
    <Button
      target={end ? "hang-up" : props.muted ? "unmute" : "mute"}
      modifiers={[
        buttonStyle("plain"),
        accessibilityLabel(
          end ? "End call" : props.muted ? "Unmute microphone" : "Mute microphone",
        ),
      ]}
    >
      <Image
        systemName={end ? "phone.down.fill" : props.muted ? "mic.slash.fill" : "mic.fill"}
        modifiers={[
          font({ size: 19, weight: "semibold" }),
          foregroundStyle(
            end ? "#FFFFFF" : props.muted ? "#161616" : { type: "hierarchical", style: "primary" },
          ),
          frame({ width: 46, height: 46 }),
          background(end ? "#ED323B" : props.muted ? "#FFB340" : "#88888845"),
          clipShape("circle"),
        ]}
      />
    </Button>
  );
  const details = (
    <VStack spacing={4} alignment="leading">
      <Text modifiers={[font({ size: 16, weight: "semibold" }), lineLimit(1)]}>{props.title}</Text>
      <HStack spacing={6}>
        {icon(15)}
        <Text
          modifiers={[
            font({ size: 13 }),
            foregroundStyle({ type: "hierarchical", style: "secondary" }),
            lineLimit(1),
          ]}
        >
          {status}
        </Text>
        {!stale && <HStack modifiers={[frame({ width: 49 })]}>{timer(13)}</HStack>}
      </HStack>
    </VStack>
  );
  const row = (
    <HStack spacing={10} alignment="center">
      {details}
      <Spacer minLength={0} />
      {!stale && control(false)}
      {!stale && control(true)}
    </HStack>
  );
  return {
    banner: (
      <VStack
        modifiers={[
          padding({ all: 16 }),
          activityBackgroundTint(environment.isLiquidGlassAvailable ? "clear" : null),
        ]}
      >
        {row}
      </VStack>
    ),
    bannerSmall: (
      <HStack modifiers={[padding({ all: 10 })]}>
        {details}
        <Spacer minLength={0} />
      </HStack>
    ),
    compactLeading: icon(15),
    compactTrailing: <HStack modifiers={[frame({ width: 42 })]}>{timer(12)}</HStack>,
    minimal: icon(14),
    expandedBottom: row,
  };
};

export default createLiveActivity<CallStatus>("TangentVoiceCall", voiceLayout);
