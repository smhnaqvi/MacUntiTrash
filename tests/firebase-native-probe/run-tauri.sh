#!/bin/bash
set -euo pipefail

probe_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_dir="$(cd -- "$probe_dir/../.." && pwd)"
if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && "$2" != --keep-app ) ]]; then
    echo "Usage: $0 /path/to/SpaceGlanceFirebaseProbe.app [--keep-app]" >&2
    exit 2
fi
sdk_app="$(cd -- "$1" && pwd)"
codesign --verify --deep --strict "$sdk_app"

cli="$repo_dir/node_modules/@tauri-apps/cli/tauri.js"
if [[ ! -f "$cli" ]]; then
    echo "The project's pinned Tauri CLI must be installed in node_modules." >&2
    exit 1
fi
if ! command -v cargo >/dev/null; then
    echo "Add the directory containing cargo and rustc to PATH." >&2
    exit 1
fi

work_dir="$(mktemp -d /private/tmp/spaceglance-firebase-tauri.XXXXXXXX)"
trap 'rm -rf -- "$work_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export MACOSX_DEPLOYMENT_TARGET=12.0
export CARGO_NET_OFFLINE="${CARGO_NET_OFFLINE:-true}"
export CARGO_TARGET_DIR="$work_dir/target"
export CARGO_PROFILE_DEV_DEBUG=0
export CARGO_PROFILE_DEV_STRIP=none
export CARGO_INCREMENTAL=0
export CLANG_MODULE_CACHE_PATH="$work_dir/clang-cache"

registry="${CARGO_HOME:-$HOME/.cargo}/registry"
export CARGO_HOME="$work_dir/cargo-home"
mkdir "$CARGO_HOME"
if [[ -d "$registry" ]]; then
    ditto "$registry" "$CARGO_HOME/registry"
fi

crate_dir="$work_dir/src-tauri"
ditto "$probe_dir/tauri" "$crate_dir"
cp "$repo_dir/src-tauri/Cargo.lock" "$crate_dir/Cargo.lock"
mkdir "$crate_dir/sdk" "$crate_dir/icons"
cp "$repo_dir/src-tauri/icons/32x32.png" "$crate_dir/icons/icon.png"
cp "$sdk_app/Contents/Frameworks/libsession_probe.dylib" "$crate_dir/sdk/"
ditto "$sdk_app/Contents/Resources" "$crate_dir/sdk/Resources"

# Prune the staged lockfile for the probe manifest and require the same crate versions and checksums.
locked_crates() {
    awk '/^name = / { name = $3 } /^version = / { version = $3 }
         /^checksum = / { print name, version, $3 }' "$1" | LC_ALL=C sort -u
}
cargo update --manifest-path "$crate_dir/Cargo.toml" --workspace
extra_crates="$(LC_ALL=C comm -23 <(locked_crates "$crate_dir/Cargo.lock") \
    <(locked_crates "$repo_dir/src-tauri/Cargo.lock"))"
if [[ -n "$extra_crates" ]]; then
    printf 'The probe resolved crates outside the project lockfile:\n%s\n' "$extra_crates" >&2
    exit 1
fi
cargo build --manifest-path "$crate_dir/Cargo.toml" --locked --features custom-protocol --jobs 6
cargo tree --manifest-path "$crate_dir/Cargo.toml" --locked --depth 1
(
    cd -- "$work_dir"
    node "$cli" --version
    node "$cli" bundle --debug --features custom-protocol --no-sign --ci --bundles app
)

app_name=SpaceGlanceFirebaseTauriProbe.app
bundled_app="$CARGO_TARGET_DIR/debug/bundle/macos/$app_name"
codesign --force --sign - --timestamp=none "$bundled_app/Contents/Frameworks/libsession_probe.dylib"
codesign --force --sign - --timestamp=none "$bundled_app"
mkdir "$work_dir/relocated"
mv "$bundled_app" "$work_dir/relocated/"
app="$work_dir/relocated/$app_name"
du -sh "$work_dir" "$app"
rm -rf -- "$CARGO_TARGET_DIR" "$crate_dir/sdk"

executable="$app/Contents/MacOS/spaceglance-firebase-tauri-probe"
library="$app/Contents/Frameworks/libsession_probe.dylib"
for binary in "$executable" "$library"; do
    build_version="$(xcrun vtool -show-build "$binary")"
    printf '%s\n' "$build_version"
    grep -Eq '^[[:space:]]*minos 12\.0[[:space:]]*$' <<< "$build_version"
done
xcrun otool -L "$executable"
/usr/libexec/PlistBuddy -c 'Print :LSUIElement' "$app/Contents/Info.plist" | grep -qx true
codesign --verify --deep --strict --verbose=2 "$app"

python3 - "$executable" <<'PY'
import subprocess
import sys

for fixture, effects in (("locked", 0), ("restored", 1)):
    result = subprocess.run(
        [sys.argv[1], fixture], capture_output=True, text=True, timeout=45
    )
    print(result.stdout, end="")
    print(result.stderr, end="", file=sys.stderr)
    marker = (
        f"PASS fixture={fixture} webview_visible=false linked_sdks=4 "
        f"packaged_manifests=4 sample_requests=1 sample_effects={effects}"
    )
    if result.returncode != 0 or marker not in result.stdout.splitlines():
        raise SystemExit(f"WebView fixture {fixture} failed (exit {result.returncode})")
PY

if [[ ${2:-} == --keep-app ]]; then
    output_dir="$(mktemp -d /private/tmp/spaceglance-firebase-tauri-app.XXXXXXXX)"
    mv "$app" "$output_dir/"
    printf 'Signed Tauri probe: %s/%s\n' "$output_dir" "$app_name"
fi
