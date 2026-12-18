// Tangent(FORK-DMG-001). Older hosts omit Range from the CORS preflight
// response and hide Content-Range. HEAD exposes Content-Length without reading
// the payload. Use it to request the trailer with a single explicit range.
export async function diskImageSizeHint(src: string, sector: number, signal?: AbortSignal) {
  if (!/^https?:\/\//i.test(src) || new URL(src).origin === globalThis.location?.origin)
    return undefined;
  try {
    const response = await fetch(src, {
      method: "HEAD",
      cache: "no-store",
      signal: signal ?? null,
    });
    const size = Number(response.headers.get("content-length"));
    if (response.status === 200 && Number.isSafeInteger(size) && size >= sector) return size;
  } catch {
    signal?.throwIfAborted();
  }
  // Servers without HEAD support may still honor a suffix range.
  return undefined;
}
