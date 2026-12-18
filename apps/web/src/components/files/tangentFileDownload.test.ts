import { mSource } from "gt-react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { downloadWorkspaceFile } from "./tangentFileDownload";

import { toastManager } from "../ui/toast";
import { formatBytes } from "~/lib/formatBytes";

function observeDownloads() {
  return {
    add: vi.spyOn(toastManager, "add"),
    update: vi.spyOn(toastManager, "update"),
    close: vi.spyOn(toastManager, "close"),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const file = { name: "My app.dmg", source: "https://host.test/secret-location" };
it("shows a cancellable download immediately, even before the host replies", async () => {
  const toast = observeDownloads();
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const pending = Promise.withResolvers<typeof file>();
  const download = downloadWorkspaceFile(mSource, () => pending.promise);
  expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ type: "loading", timeout: 0 }));
  toast.add.mock.calls[0]?.[0].actionProps?.onClick?.(new Event("click") as never);
  expect(toast.close).toHaveBeenCalledWith(toast.add.mock.results[0]?.value);
  pending.resolve(file);
  await download;
  expect(request).not.toHaveBeenCalled();
  expect(toast.add).toHaveBeenCalledTimes(1);
});
it("cancels the active request quietly", async () => {
  const toast = observeDownloads();
  const started = Promise.withResolvers<AbortSignal>();
  vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) => {
    started.resolve(signal);
    return new Promise<Response>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    );
  });
  const download = downloadWorkspaceFile(mSource, async () => file);
  const signal = await started.promise;
  toast.add.mock.calls[0]?.[0].actionProps?.onClick?.(new Event("click") as never);
  await download;
  expect(signal.aborted).toBe(true);
  expect(toast.add).toHaveBeenCalledTimes(1);
});
it.each([true, false])(
  "reports progress without exposing the URL and preserves all bytes with known length %s",
  async (known) => {
    const toast = observeDownloads();
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array([1, 0, 255]), {
          headers: known ? { "content-length": "3" } : {},
        }),
    );
    const anchor = { click: vi.fn(), download: "" };
    vi.stubGlobal("document", { createElement: () => anchor });
    const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await downloadWorkspaceFile(mSource, async () => file);
    expect(toast.update).toHaveBeenCalledWith(
      toast.add.mock.results[0]?.value,
      expect.objectContaining({ description: file.name }),
    );
    expect(toast.update).toHaveBeenLastCalledWith(toast.add.mock.results[0]?.value, {
      title: "Downloading " + formatBytes(3) + (known ? " / " + formatBytes(3) : ""),
    });
    expect(JSON.stringify(toast.update.mock.calls)).not.toContain("secret-location");
    expect(anchor.download).toBe(file.name);
    expect(anchor.click).toHaveBeenCalledOnce();
    const actual = blob.mock.calls[0]![0] as Blob;
    expect(new Uint8Array(await actual.arrayBuffer())).toEqual(new Uint8Array([1, 0, 255]));
    expect(toast.close).toHaveBeenCalledWith(toast.add.mock.results[0]?.value);
    vi.advanceTimersByTime(30000);
    expect(revoke).toHaveBeenCalledWith("blob:test");
  },
);
it("replaces failed downloads with one visible error", async () => {
  const toast = observeDownloads();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
  await downloadWorkspaceFile(mSource, async () => file);
  expect(toast.close).toHaveBeenCalledWith(toast.add.mock.results[0]?.value);
  expect(toast.add).toHaveBeenLastCalledWith(expect.objectContaining({ type: "error" }));
});
