/* oxlint-disable t3code/no-untranslated-copy -- Personal iOS call controls. */
import { useEffectEvent, useLayoutEffect, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import { AppText } from "../../components/ui/AppText";
import { CallButton } from "./PhoneCallControls";
import { cameraConstraints, phoneRtc } from "./tangentRtc";
import { useCallCamera } from "./TangentVoice";
import { cameraLayout } from "./cameraLayout";

type Camera = NonNullable<ReturnType<typeof useCallCamera>>;

export function usePhoneCamera(
  input: Parameters<typeof cameraLayout>[0] & {
    atEnd: boolean;
    toEnd: () => void;
    typing: boolean;
    hidden: boolean;
  },
) {
  const camera = useCallCamera();
  const [reading, setReading] = useState(false);
  if (reading && (input.atEnd || !camera)) setReading(false);
  const frame = camera && !input.hidden && input.width > 0 ? cameraLayout(input) : null;
  return {
    lane: frame?.lane ?? 0,
    feedWidth: frame?.split ? input.width - frame.lane : null,
    spacer: frame?.spacer ?? 0,
    onScroll: (atEnd: boolean, dragging: boolean) => {
      if (camera && dragging && !atEnd) setReading(true);
    },
    preview:
      frame && camera ? (
        <CameraPreview
          key={camera.stream.toURL()}
          camera={camera}
          frame={frame}
          top={input.top}
          docked={!frame.split && (reading || input.typing || input.keyboard > 0)}
          onOpen={() => {
            if (!reading) input.toEnd();
          }}
        />
      ) : null,
  };
}

function CameraPreview({
  camera,
  frame,
  top,
  docked,
  onOpen,
}: {
  camera: Camera;
  frame: ReturnType<typeof cameraLayout>;
  top: number;
  docked: boolean;
  onOpen(): void;
}) {
  const track = camera.stream.getVideoTracks()[0];
  const [front, setFront] = useState(track?.getSettings().facingMode === "user");
  const [flipping, setFlipping] = useState(false);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const opened = useEffectEvent(onOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the native feed after opening video or switching between overlay and split.
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => opened());
    return () => cancelAnimationFrame(id);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A split change rewraps the feed even when its messages stay the same.
  }, [frame.split]);
  const small = docked && !zoom;
  const width = zoom ? frame.zoomWidth : frame.width;
  const height = zoom ? (width * 16) / 9 : frame.height;
  const x = zoom ? frame.center - width / 2 : frame.left;
  const y = zoom ? top + 8 + (frame.room - height) / 2 : frame.top;
  const motion = useAnimatedStyle(() => ({
    transform: [
      { translateX: withTiming(small ? frame.dockLeft - x - width / 2 : 0, { duration: 210 }) },
      { translateY: withTiming(small ? top + 35 - y - height / 2 : 0, { duration: 210 }) },
      { scale: withTiming(small ? 54 / Math.max(1, height) : 1, { duration: 210 }) },
    ],
  }));
  const RTCView = phoneRtc()?.rtc.RTCView;
  if (!RTCView || !track || width < 1) return null;
  const flip = async () => {
    if (flipping) return;
    setFlipping(true);
    setFailed(false);
    try {
      await track.applyConstraints(cameraConstraints(!front));
      const current = track.getSettings().facingMode === "user";
      setFailed(current === front);
      setFront(current);
    } catch {
      setFailed(true);
    }
    setFlipping(false);
  };
  return (
    <>
      {zoom || (!frame.split && !small) ? (
        <View
          pointerEvents={zoom ? "auto" : "none"}
          className="absolute inset-x-0 top-0 bg-screen"
          style={{ height: zoom ? top + frame.room + 18 : top + frame.spacer - 4 }}
        />
      ) : null}
      <Animated.View
        pointerEvents="box-none"
        style={[
          {
            position: "absolute",
            left: x,
            top: y,
            width,
            height,
            borderRadius: small ? 40 : 21,
            overflow: "hidden",
            backgroundColor: "black",
          },
          motion,
        ]}
      >
        <View pointerEvents="none" className="flex-1">
          <RTCView
            style={{ flex: 1 }}
            streamURL={camera.stream.toURL()}
            objectFit="contain"
            mirror={front}
          />
        </View>
        {!small && (
          <>
            <View className="absolute right-2 top-2">
              <CallButton
                accessibilityLabel={zoom ? "Shrink camera" : "Enlarge camera"}
                variant="overlay"
                icon={
                  zoom ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
                }
                onPress={() => setZoom(!zoom)}
              />
            </View>
            {height >= 114 && (
              <View className="absolute bottom-2 right-2">
                <CallButton
                  accessibilityLabel="Flip camera"
                  icon="camera.rotate"
                  variant="overlay"
                  disabled={flipping}
                  onPress={() => void flip()}
                />
              </View>
            )}
            {failed && (
              <AppText
                accessibilityRole="alert"
                className="absolute inset-x-0 top-1/2 bg-black/60 p-2 text-center text-sm text-white"
              >
                Couldn’t switch cameras.
              </AppText>
            )}
          </>
        )}
      </Animated.View>
      {small && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Enlarge camera"
          className="absolute h-[54px] w-[44px]"
          style={{ left: frame.dockLeft - 22, top: top + 8 }}
          onPress={() => setZoom(true)}
        >
          <View className="absolute right-0 top-0 size-3 rounded-full border-2 border-screen bg-green-500" />
        </Pressable>
      )}
    </>
  );
}
