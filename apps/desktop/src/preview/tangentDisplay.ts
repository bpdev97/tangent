import {
  desktopCapturer,
  Menu,
  type BrowserWindow,
  type DesktopCapturerSource,
  type DisplayMediaRequestHandlerHandlerRequest as MediaRequest,
  type MenuItemConstructorOptions,
  type Streams,
} from "electron";

// A session has a single display handler. Keep Preview's one-shot tab recording
// grant separate. The ordinary display picker is restricted to the app frame.
function canShare(request: MediaRequest, window: BrowserWindow | undefined, origin: string) {
  return !!(
    request.userGesture &&
    request.videoRequested &&
    !request.audioRequested &&
    window &&
    !window.isDestroyed() &&
    request.frame &&
    request.frame === window.webContents.mainFrame &&
    request.frame.url.startsWith(origin + "/") &&
    (request.securityOrigin === origin || request.securityOrigin === origin + "/")
  );
}

function sourceMenu(
  sources: DesktopCapturerSource[],
  select: (source: DesktopCapturerSource) => void,
) {
  const items: MenuItemConstructorOptions[] = [];
  for (const kind of ["screen", "window"]) {
    const group = sources.filter((s) => s.id.startsWith(kind + ":"));
    if (!group.length) continue;
    if (items.length) items.push({ type: "separator" });
    items.push({ label: kind === "screen" ? "Share a screen" : "Share a window", enabled: false });
    for (const [i, source] of group.entries()) {
      const name =
        source.name.replace(/\s+/g, " ").trim() ||
        (kind === "screen" ? "Display " : "Window ") + (i + 1);
      items.push({ label: name, click: () => select(source) });
    }
  }
  return items;
}

const desktop = {
  sources: () =>
    desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 0, height: 0 },
    }),
  show: (items: MenuItemConstructorOptions[], window: BrowserWindow, cancel: () => void) =>
    Menu.buildFromTemplate(items).popup({ window, callback: cancel }),
};

export async function pickDisplay(
  request: MediaRequest,
  respond: (streams: Streams) => void,
  window: BrowserWindow | undefined,
  origin: string,
  picker = desktop,
) {
  let answered = false;
  const finish = (source?: DesktopCapturerSource) => {
    if (answered) return;
    answered = true;
    respond(source && canShare(request, window, origin) ? { video: source } : {});
  };
  try {
    if (!window || !canShare(request, window, origin)) return finish();
    const sources = await picker.sources();
    const items = sourceMenu(sources, finish);
    if (!items.length || !canShare(request, window, origin)) return finish();
    items.push({ type: "separator" }, { label: "Cancel", click: () => finish() });
    picker.show(items, window, () => finish());
  } catch {
    finish();
  }
}
