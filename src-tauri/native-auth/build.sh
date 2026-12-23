#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 || "$1" != /* ]]; then
    echo "Usage: $0 /absolute/output/directory" >&2
    exit 2
fi
output="$1"
package="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export MACOSX_DEPLOYMENT_TARGET=12.0
export GIT_TERMINAL_PROMPT=0
unset FIREBASE_SOURCE_FIRESTORE

if [[ -n "${SPACEGLANCE_AUTH_SCRATCH_DIR:-}" ]]; then
    if [[ "$SPACEGLANCE_AUTH_SCRATCH_DIR" != /* ]]; then
        echo "SPACEGLANCE_AUTH_SCRATCH_DIR must be an absolute path." >&2
        exit 2
    fi
    scratch="$SPACEGLANCE_AUTH_SCRATCH_DIR"
    mkdir -p "$scratch"
else
    scratch="$(mktemp -d /private/tmp/spaceglance-auth-build.XXXXXXXX)"
    trap 'rm -rf -- "$scratch"' EXIT
fi
export CLANG_MODULE_CACHE_PATH="$scratch/clang-cache"
swift_options=(
    --package-path "$package" --scratch-path "$scratch/build"
    --cache-path "$scratch/cache" --security-path "$scratch/security" --config-path "$scratch/config"
    --enable-dependency-cache --manifest-cache none --disable-netrc --disable-keychain
    --only-use-versions-from-resolved-file --configuration release
)
xcrun swift build "${swift_options[@]}" --jobs 4 --product SpaceGlanceAuth
products="$(xcrun swift build "${swift_options[@]}" --show-bin-path)"
library="$products/libSpaceGlanceAuth.dylib"
xcrun otool -D "$library" | grep -Fxq '@rpath/libSpaceGlanceAuth.dylib'

shopt -s nullglob
bundles=("$products"/*.bundle)
if [[ ${#bundles[@]} -eq 0 ]]; then
    echo "SwiftPM produced no SDK resource bundles." >&2
    exit 1
fi
mkdir -p "$output"
ditto "$library" "$output/libSpaceGlanceAuth.dylib"
for bundle in "${bundles[@]}"; do
    ditto "$bundle" "$output/${bundle##*/}"
done
