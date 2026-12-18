/* oxlint-disable t3code/no-untranslated-copy -- Fork-only progress messages stay outside upstream catalogs. */
// Tangent(FORK-DMG-001). Signed workspace files must stay inside the desktop renderer.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, msg } from "gt-react";
import { formatBytes } from "~/lib/formatBytes";
import { toastManager } from "../ui/toast";

interface PreparedFile {
  name: string;
  source: string | Blob;
}

// Count on the existing stream. A second reader (or an array of chunks) can retain
// the whole installer in the renderer heap while Chromium also stores the blob.
async function readDownload(response: Response, report: (amount: string) => void) {
  if (!response.body) return response.blob();
  const size = Number(response.headers.get("Content-Length"));
  let bytes = 0;
  let nextUpdate = 0;
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        bytes += chunk.byteLength;
        const now = performance.now();
        if (now < nextUpdate) return;
        nextUpdate = now + 150;
        const amount = formatBytes(bytes);
        report(size >= bytes && size > 0 ? amount + " / " + formatBytes(size) : amount);
      },
    }),
  );
  return new Response(stream, {
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/octet-stream" },
  }).blob();
}

/** Show feedback even while resolving the path or waiting for a signed URL.
 * Completion means the native save dialog can take over. Only the OS knows
 * whether the user ultimately saved the file. */
export async function downloadWorkspaceFile(m: M, prepare: () => Promise<PreparedFile>) {
  const controller = new AbortController();
  const { signal } = controller;
  const id = toastManager.add({
    type: "loading",
    title: m(msg("Preparing file download…")),
    timeout: 0,
    actionProps: {
      children: m(msg("Cancel")),
      onClick: () => {
        controller.abort();
        toastManager.close(id);
      },
    },
  });
  try {
    const { source, name } = await prepare();
    if (signal.aborted) return;
    let file: Blob;
    if (typeof source === "string") {
      toastManager.update(id, { title: "Downloading file…", description: name });
      const response = await fetch(source, { signal });
      if (!response.ok) throw new Error(m(msg("The file could not be loaded. Try again.")));
      file = await readDownload(response, (amount) =>
        toastManager.update(id, { title: "Downloading " + amount }),
      );
    } else file = source;
    if (signal.aborted) return;
    const url = URL.createObjectURL(file);
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  } catch (cause) {
    if (!signal.aborted)
      toastManager.add({
        type: "error",
        title: m(msg("Could not download file")),
        description: thrownErrorMessage(cause, m) ?? m(msg("Please try again.")),
      });
  } finally {
    if (!signal.aborted) toastManager.close(id);
  }
}
