#!/bin/bash
set -euo pipefail

probe_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export MACOSX_DEPLOYMENT_TARGET=12.0

rustc_bin="${RUSTC:-rustc}"
if ! command -v "$rustc_bin" >/dev/null; then
    echo "Set RUSTC to the full path of rustc or make rustc available on PATH." >&2
    exit 1
fi

case "$(uname -m)" in
    arm64 | x86_64) swift_arch="$(uname -m)" ;;
    *) echo "Unsupported macOS architecture" >&2; exit 1 ;;
esac

# Use the system temporary directory even when the caller sets TMPDIR inside the repo.
build_dir="$(mktemp -d /tmp/spaceglance-firebase-native-probe.XXXXXXXX)"
trap 'rm -rf -- "$build_dir"' EXIT
export CLANG_MODULE_CACHE_PATH="$build_dir/clang-cache"

xcrun swiftc -target "$swift_arch-apple-macosx$MACOSX_DEPLOYMENT_TARGET" \
    -module-cache-path "$build_dir/swift-cache" -warnings-as-errors -emit-library \
    -Xlinker -install_name -Xlinker @rpath/libsession_probe.dylib \
    "$probe_dir/Session.swift" -o "$build_dir/libsession_probe.dylib"

"$rustc_bin" --edition=2024 --test -D warnings "$probe_dir/probe.rs" \
    -L "native=$build_dir" -l dylib=session_probe -C link-arg=-Wl,-rpath,@loader_path \
    -o "$build_dir/probe"

xcrun vtool -show-build "$build_dir/libsession_probe.dylib"
xcrun vtool -show-build "$build_dir/probe"
xcrun otool -L "$build_dir/probe"
"$build_dir/probe" --nocapture
