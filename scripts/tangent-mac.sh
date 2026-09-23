#!/bin/bash
# Compile on the mini. Only the app, server and packaging resources leave the machine.
set -euo pipefail
version=$1
out=$2
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$out" = /* ]]
[[ "$(uname -sm)" = 'Darwin arm64' ]]
revision="$(git rev-parse HEAD)"
mkdir -p "$out"
# The bundle cache can be a symlink inside the checkout. Give the isolation
# probe the physical staging path so it checks the actual ancestor directories.
out="$(cd "$out" && pwd -P)"
work="$(mktemp -d "$out/work.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
unset GH_TOKEN GH_CONFIG_DIR GITHUB_TOKEN DYLD_FRAMEWORK_PATH T3CODE_HOME T3CODE_CLI_MAC_SIGN_IDENTITY APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
export T3CODE_DESKTOP_UPDATE_REPOSITORY=bpdev97/tangent
git clone -q --local --no-tags --no-checkout . "$work/source"
cd "$work/source"
git sparse-checkout set --no-cone '/*' '!/.repos/'
git checkout -q --detach "$revision"
export PATH="$PWD/node_modules/.bin:$PATH"
vp install --frozen-lockfile --filter=@t3tools/desktop... --filter=t3... --filter=@t3tools/scripts...
node scripts/update-release-package-versions.ts "$version"

mkdir "$work/inputs" "$work/tmp" "$work/monitor" "$work/monitor/darwin-arm64"
vp run --filter t3 build
node apps/server/scripts/cli.ts build-exe --verbose
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target aarch64-apple-darwin
cp native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor "$work/monitor/darwin-arm64/"
node scripts/build-cli-archive.ts --platform mac --arch arm64 --version "$version" \
  --resource-monitor-dir "$work/monitor" --output-dir "$work/inputs"
node scripts/smoke-cli-archive.ts --archive "$work/inputs/tangent-server-$version-darwin-arm64.tar.gz" --expect-version "$version"

# Keep the generated icon and installer artwork alongside the binary. Do not ship the
# workspace, package-manager configuration or node_modules to the signing job.
TMPDIR="$work/tmp/" node scripts/build-desktop-artifact.ts --platform mac --arch arm64 \
  --target dmg --keep-stage --build-version "$version" --output-dir "$work/desktop" --verbose
stage=("$work"/tmp/t3code-desktop-mac-stage-*/app)
test "${#stage[@]}" = 1
cp "${stage[0]}/apps/desktop/resources/icon.icns" "${stage[0]}/apps/desktop/resources/dmg/dmg-background-latest.png" "$work/inputs/"
mv "$work/desktop/tangent-$version-arm64.zip" "$work/inputs/app.zip"
cd "$work/inputs"
unzip -p app.zip Tangent.app/Contents/Resources/app-update.yml | grep -q '^repo: tangent$'
printf '%s\n%s\n' "$revision" "$version" > source.txt
COPYFILE_DISABLE=1 tar -cf "$work/mini.tar" app.zip icon.icns dmg-background-latest.png source.txt tangent-server-*.tar.gz
mv "$work/mini.tar" "$out/mini.tar"
echo "Built $revision for signing."
