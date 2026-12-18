# FORK-DMG-001 · Disk image previews

## Why

Opening a DMG from a chat link failed on desktop even though Save file worked.
The viewer requests the last 512 bytes. A cross-origin suffix range needs a preflight
that allows Range, and the viewer needs access to the Content-Range response.

## Behavior

Upstream now allows the Range request header and exposes Content-Range. For a host
that predates this change, the client checks Content-Length with HEAD and uses an
explicit byte range. Relative paths and blobs keep the existing probe.

## Upstream hooks

- `apps/server/src/http.test.ts` requests Range explicitly during preflight. Upstream owns
  the header declarations and response assertions.
- `apps/web/src/components/files/diskImage.ts` calls the adjacent `tangentDiskImage.ts`
- `AttachmentFilePreview.tsx` and `useFileDownload.ts` share the progress and cancellation logic in
  `tangentFileDownload.ts` so both Save and Download give immediate feedback. Use upstream’s
  translated preparation and download messages in one toast. Skip the upstream 300 ms timer so cancellation is available
  while the signed URL is pending. Keep upstream’s sequential transfers and grouped failure
  report for multiple files. Route a selection of one file through the cancellable helper. Keep the shared helper until both entry points offer
  byte progress and cancellation. The context menu uses upstream’s `useFileUrl`
  for the permission check and signed URL.

## Resolving conflicts

Prefer upstream's HTTP middleware and image reader. Keep only missing header
declarations and the size hint while clients use older hosts.

## Never

Keep authentication, signed asset URLs, origin rules, cancellation and byte limits
intact. Never read the entire disk image just to learn its size.

## Remove when

Drop the extra preflight request header when upstream tests it directly. Drop the
client compatibility code when supported hosts all include those headers or the
upstream viewer handles older hosts.

## Verify

Run `vp test run apps/server/src/http.test.ts apps/web/src/components/files/{diskImage,tangentDiskImage,tangentFileDownload}.test.ts`.
Click an absolute path to a large DMG in desktop chat. Check the app and Applications
link appear, then use Save file and compare the download checksum with the original.
Both Save and the context menu share `tangentFileDownload.ts`. Check that progress
starts before the signed URL returns and cancellation prevents a save dialog. The
file still has to arrive before macOS can show that dialog. Keep the URL out of
toasts and use a single stream.
