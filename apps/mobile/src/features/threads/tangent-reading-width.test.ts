import { expect, it } from "vite-plus/test";
import { capThreadReadingWidth, threadLaneContainerStyle } from "./tangent-reading-width";

it("caps wide or unbounded threads without widening narrow ones", () => {
  expect([undefined, 960, 390].map(capThreadReadingWidth)).toEqual([640, 640, 390]);
});

it("includes asymmetric safe areas exactly once and leaves Android alone", () => {
  const input = { isIOS: true, maxWidth: 640, minimumPadding: 16, leftInset: 40, rightInset: 8 };
  expect(threadLaneContainerStyle(input)).toEqual({
    alignSelf: "center",
    width: "100%",
    maxWidth: 688,
    paddingLeft: 56,
    paddingRight: 24,
  });
  expect(threadLaneContainerStyle({ ...input, isIOS: false })).toBeNull();
  expect(threadLaneContainerStyle({ ...input, maxWidth: undefined })).toBeNull();
});
