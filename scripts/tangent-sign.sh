#!/bin/bash
# Reuse the release signing helpers without recompiling or launching an arm64 app on Intel.
set -euo pipefail
version=$1
bundle=$2
mode=${3:-sign}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$bundle" = /* ]]
[[ "$mode" = sign || "$mode" = rehearsal ]]
root=$PWD
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export T3CODE_DESKTOP_UPDATE_REPOSITORY=bpdev97/tangent
server="tangent-server-$version-darwin-arm64"
tar -xf "$bundle" -C "$work"
printf '%s\n%s\n' "$(git rev-parse HEAD)" "$version" | cmp - "$work/source.txt"
ditto -x -k "$work/app.zip" "$work"
tar -xzf "$work/$server.tar.gz" -C "$work"
app="$work/Tangent.app"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
lipo "$app/Contents/MacOS/Tangent" -verify_arch arm64
lipo "$work/$server/t3" -verify_arch arm64
mkdir -p "$work/dmg"
mv "$work/dmg-background-latest.png" "$work/dmg/"
if [[ "$mode" = sign ]]; then
  : "${T3CODE_CLI_MAC_SIGN_IDENTITY:?}" "${APPLE_API_KEY:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
  [[ "$T3CODE_CLI_MAC_SIGN_IDENTITY" = 'Developer ID Application: '* ]]
else
  unset T3CODE_CLI_MAC_SIGN_IDENTITY APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
fi
cd scripts
node --input-type=module - "$version" "$work" "$server" "$mode" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { signMacArchiveContents } from "./build-cli-archive.ts";
import { createBuildConfig } from "./build-desktop-artifact.ts";
import sign from "./sign-macos.ts";
const [version, work, server, mode] = process.argv.slice(2);
const run = job => Effect.runPromise(Effect.provide(Effect.scoped(job), NodeServices.layer));
const electronVersion = JSON.parse(fs.readFileSync("../apps/desktop/package.json")).dependencies.electron;
const { appId, productName, artifactName, dmg, publish } = await run(
  createBuildConfig("mac", "dmg", version, true, false, undefined, undefined)
);
if (publish?.[0]?.repo !== "tangent") throw Error("Wrong update feed");
fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({
  name: "t3code", version, private: true, description: "Tangent", author: "Tangent",
  build: { appId, productName, artifactName, dmg, publish, electronVersion,
    directories: { buildResources: "." }, mac: { icon: "icon.icns", target: ["dmg", "zip"] } }
}));
const contentDir = path.join(work, server);
await run(signMacArchiveContents({ repoRoot: path.resolve(".."), contentDir,
  executablePath: path.join(contentDir, "t3"), notarySubmissionFile: Option.none() }));
if (mode === "sign") {
  await sign({ app: path.join(work, "Tangent.app"), platform: "darwin", version: electronVersion,
    identity: process.env.T3CODE_CLI_MAC_SIGN_IDENTITY, optionsForFile: () => ({ hardenedRuntime: true }) });
}
NODE
cd "$root"
codesign --verify --strict "$work/$server/t3"
if [[ "$mode" = sign ]]; then
  codesign --verify --deep --strict "$app"
  for file in "$app" "$work/$server/t3"; do
    codesign -dv --verbose=4 "$file" 2>&1 | grep '^Authority=Developer ID Application:'
  done
  ditto -c -k --keepParent "$app" "$work/notarize.zip"
  xcrun notarytool submit "$work/notarize.zip" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" \
    --issuer "$APPLE_API_ISSUER" --wait --output-format json | node -e '
      const result = JSON.parse(require("fs").readFileSync(0));
      console.log(result.id, result.status);
      if (result.status !== "Accepted") process.exit(1)'
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
fi
CSC_IDENTITY_AUTO_DISCOVERY=false vp exec --filter @t3tools/desktop -- electron-builder \
  --projectDir "$work" --prepackaged "$app" --mac --arm64 --publish never
output="$root/release-$mode"
if [[ "$mode" = rehearsal ]]; then output="$(dirname "$bundle")/rehearsal"; fi
mkdir -p "$output"
COPYFILE_DISABLE=1 tar -czf "$output/$server.tar.gz" -C "$work" "$server"
for suffix in zip zip.blockmap dmg dmg.blockmap; do
  mv "$work/dist/tangent-$version-arm64.$suffix" "$output/"
done
mv "$work/dist/latest-mac.yml" "$output/"
grep -Fx "version: $version" "$output/latest-mac.yml"
grep -F "$(openssl dgst -sha512 -binary "$output/tangent-$version-arm64.zip" | openssl base64 -A)" "$output/latest-mac.yml"
