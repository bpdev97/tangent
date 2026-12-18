// oxlint-disable effecttsgo/node-builtin-import -- Load the upstream disk image fixture.
import * as NodeFS from "node:fs";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { httpByteSource, listDiskImage } from "./diskImage";
import { diskImageSizeHint } from "./tangentDiskImage";

const fixture = NodeFS.readFileSync(
  new URL("../../../test/fixtures/disk-images/demo.dmg", import.meta.url),
);
const url = "https://host.example.test/file.dmg";
afterEach(() => vi.unstubAllGlobals());

it("lists the disk image through an older host without suffix requests or exposed Content-Range", async () => {
  const ranges: string[] = [];
  vi.stubGlobal("fetch", async (_src: string, init: RequestInit) => {
    if (init.method === "HEAD")
      return new Response(null, { headers: { "content-length": String(fixture.length) } });
    const range = new Headers(init.headers).get("range") ?? "";
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!match) throw new TypeError("Failed to fetch");
    ranges.push(range);
    return new Response(fixture.subarray(Number(match[1]), Number(match[2]) + 1), { status: 206 });
  });
  const source = await httpByteSource(url, 0);
  const listing = await listDiskImage(source);
  expect(listing.volume).toBe("Demo 1.0");
  expect(ranges[0]).toBe("bytes=" + (fixture.length - 512) + "-" + (fixture.length - 1));
  expect(ranges.length).toBeGreaterThan(1);
});

it("keeps the ordinary suffix probe for relative paths, blobs and hosts without HEAD", async () => {
  const request = vi.fn(async () => new Response(null, { status: 405 }));
  vi.stubGlobal("fetch", request);
  for (const source of ["./demo.dmg", "blob:https://app.example.test/file"]) {
    expect(await diskImageSizeHint(source, 512)).toBeUndefined();
  }
  expect(request).not.toHaveBeenCalled();
  expect(await diskImageSizeHint(url, 512)).toBeUndefined();
  expect(request).toHaveBeenCalledOnce();
});

it("respects cancellation and rejects a changed file after the size probe", async () => {
  const abort = AbortSignal.abort();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    if (init.method === "HEAD")
      return new Response(null, { headers: { "content-length": "2048" } });
    return new Response(null, {
      status: 206,
      headers: { "content-range": "bytes 1536-2047/4096" },
    });
  });
  await expect(httpByteSource(url, 0, abort)).rejects.toBe(abort.reason);
  await expect(httpByteSource(url, 0)).rejects.toThrow();
});
