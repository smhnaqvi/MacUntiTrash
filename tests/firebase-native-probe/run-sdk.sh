#!/bin/bash
set -euo pipefail

probe_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export MACOSX_DEPLOYMENT_TARGET=12.0
export GIT_TERMINAL_PROMPT=0
unset FIREBASE_SOURCE_FIRESTORE

if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --keep-app ) ]]; then
    echo "Usage: $0 [--keep-app]" >&2
    exit 2
fi

rustc_bin="${RUSTC:-rustc}"
if ! command -v "$rustc_bin" >/dev/null; then
    echo "Set RUSTC to the full path of rustc or make rustc available on PATH." >&2
    exit 1
fi

# Stage the package outside the repository, including SwiftPM state and artifacts.
build_dir="$(mktemp -d /private/tmp/spaceglance-firebase-sdk.XXXXXXXX)"
trap 'rm -rf -- "$build_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export CLANG_MODULE_CACHE_PATH="$build_dir/clang-cache"
package_dir="$build_dir/package"
mkdir "$package_dir"
cp "$probe_dir"/{Package.swift,Package.resolved,Session.swift,SDKLink.swift,README.md,probe.rs,run.sh,run-sdk.sh} "$package_dir/"

free_kib="$(df -Pk "$build_dir" | awk 'NR == 2 { print $4 }')"
if [[ "$free_kib" -lt $((5 * 1024 * 1024)) ]]; then
    echo "The temporary volume needs at least 5 GiB available for the SDK build." >&2
    exit 1
fi

swift_options=(
    --package-path "$package_dir" --scratch-path "$build_dir/build"
    --config-path "$build_dir/config" --cache-path "$build_dir/cache"
    --security-path "$build_dir/security"
    --disable-dependency-cache --manifest-cache none --disable-netrc --disable-keychain
    --only-use-versions-from-resolved-file
)
xcrun swift build "${swift_options[@]}" --jobs 4 --product session_probe
bin_dir="$(xcrun swift build "${swift_options[@]}" --show-bin-path)"
du -sh "$build_dir"

app="$build_dir/SpaceGlanceFirebaseProbe.app"
contents="$app/Contents"
mkdir -p "$contents"/{MacOS,Frameworks,Resources}
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>probe</string>
    <key>CFBundleIdentifier</key><string>local.spaceglance.firebase-native-probe</string>
    <key>CFBundleName</key><string>SpaceGlance Firebase Probe</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSMinimumSystemVersion</key><string>12.0</string>
</dict></plist>
PLIST

cp "$bin_dir/libsession_probe.dylib" "$contents/Frameworks/"
shopt -s nullglob
bundles=("$bin_dir"/*.bundle)
for bundle in "${bundles[@]}"; do
    ditto "$bundle" "$contents/Resources/${bundle##*/}"
    echo "Packaged resource: ${bundle##*/}"
done
for bundle in Firebase_FirebaseAuth Firebase_FirebaseFirestore Firebase_FirebaseRemoteConfig GoogleSignIn_GoogleSignIn; do
    privacy="$contents/Resources/$bundle.bundle/Contents/Resources/PrivacyInfo.xcprivacy"
    plutil -lint "$privacy"
done

"$rustc_bin" --edition=2024 --test -D warnings --cfg firebase_sdk "$package_dir/probe.rs" \
    -L "native=$contents/Frameworks" -l dylib=session_probe \
    -C link-arg=-Wl,-rpath,@executable_path/../Frameworks -o "$contents/MacOS/probe"

for binary in "$contents/Frameworks/libsession_probe.dylib" "$contents/MacOS/probe"; do
    build_version="$(xcrun vtool -show-build "$binary")"
    printf '%s\n' "$build_version"
    grep -Eq '^[[:space:]]*minos 12\.0[[:space:]]*$' <<< "$build_version"
    xcrun otool -L "$binary"
done

codesign --force --sign - --timestamp=none "$contents/Frameworks/libsession_probe.dylib"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict --verbose=2 "$app"
"$contents/MacOS/probe" --nocapture

if [[ ${1:-} == --keep-app ]]; then
    output_dir="$(mktemp -d /private/tmp/spaceglance-firebase-app.XXXXXXXX)"
    mv "$app" "$output_dir/"
    printf 'Signed probe: %s/%s\n' "$output_dir" "${app##*/}"
fi
