export function cameraLayout(input: {
  width: number;
  height: number;
  top: number;
  left: number;
  right: number;
  keyboard: number;
  composer: number;
}) {
  const { width, height, top, left, right, keyboard, composer } = input;
  const space = width - left - right;
  const split = space >= 510;
  const room = Math.max(0, height - top - composer - keyboard - 22);
  const aspect = 9 / 16;
  // Reserve the lane independently of keyboard and editor height so typing never rewraps the feed.
  const lane = split ? Math.min(space * 0.44, Math.max(0, height - top - 112) * aspect) : 0;
  const previewWidth = split
    ? Math.min(lane, room * aspect)
    : Math.min(space - 32, Math.max(0, Math.min(338, height - top - 266)) * aspect);
  const previewHeight = previewWidth / aspect;
  return {
    split,
    lane: split ? lane + 14 : 0,
    spacer: split ? 0 : previewHeight + 20,
    width: previewWidth,
    height: previewHeight,
    left: split
      ? width - right - 12 - (lane + previewWidth) / 2
      : left + (space - previewWidth) / 2,
    top: top + 8 + (split ? Math.max(0, room - previewHeight) : 0),
    dockLeft: width - right - 28,
    zoomWidth: Math.min(space - 24, room * aspect),
    center: left + space / 2,
    room,
  };
}
