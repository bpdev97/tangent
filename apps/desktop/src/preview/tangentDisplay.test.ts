import type {
  BrowserWindow,
  DisplayMediaRequestHandlerHandlerRequest as MediaRequest,
  MenuItemConstructorOptions,
} from "electron";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { pickDisplay } from "./tangentDisplay.ts";

const sources = vi.fn();
const menu = vi.fn();
const picker = { sources, show: menu };
const origin = "t3code://app";
const frame = { url: origin + "/chat" };
const window = {
  isDestroyed: () => false,
  webContents: { mainFrame: frame },
} as unknown as BrowserWindow;
const request = {
  frame,
  securityOrigin: origin,
  userGesture: true,
  videoRequested: true,
  audioRequested: false,
} as MediaRequest;
const display = { id: "screen:123", name: "Screen 1" },
  editor = { id: "window:123", name: "Editor" };
beforeEach(() => {
  vi.clearAllMocks();
  sources.mockResolvedValue([display, editor]);
});

it("requires a selection in the trusted main frame and returns just that video source once", async () => {
  const reply = vi.fn();
  await pickDisplay(request, reply, window, origin, picker);
  expect(reply).not.toHaveBeenCalled();
  expect(sources).toHaveBeenCalledOnce();
  const items: MenuItemConstructorOptions[] = menu.mock.calls[0]![0];
  const choose = items.find((i) => i.label === "Editor")?.click;
  expect(choose).toBeTypeOf("function");
  Reflect.apply(choose!, null, []);
  menu.mock.calls[0]![2]();
  expect(reply.mock.calls).toEqual([[{ video: editor }]]);
});

it("declines foreign origins, stale frames, system audio and requests without a gesture", async () => {
  for (const invalid of [
    { securityOrigin: "https://outside.invalid" },
    { frame: null },
    { frame: { ...frame } },
    { audioRequested: true },
    { userGesture: false },
    { videoRequested: false },
  ]) {
    const reply = vi.fn();
    await pickDisplay({ ...request, ...invalid } as MediaRequest, reply, window, origin, picker);
    expect(reply.mock.calls).toEqual([[{}]]);
  }
  expect(sources).not.toHaveBeenCalled();
});

it("never defaults to the first display on dismissal, navigation or permission failure", async () => {
  const reply = vi.fn();
  await pickDisplay(request, reply, window, origin, picker);
  menu.mock.calls[0]![2]();
  sources.mockRejectedValueOnce(Error("access denied"));
  await pickDisplay(request, reply, window, origin, picker);
  let closed = false;
  await pickDisplay(
    request,
    reply,
    { webContents: window.webContents, isDestroyed: () => closed } as BrowserWindow,
    origin,
    picker,
  );
  closed = true;
  const items: MenuItemConstructorOptions[] = menu.mock.calls[1]![0];
  Reflect.apply(items.find((i) => i.label === "Screen 1")!.click!, null, []);
  expect(reply.mock.calls).toEqual([[{}], [{}], [{}]]);
});
