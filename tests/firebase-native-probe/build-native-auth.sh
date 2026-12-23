#!/bin/bash
set -euo pipefail

probe_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && "$2" != --keep-app ) ]]; then
    echo "Usage: $0 /path/to/SpaceGlanceFirebaseProbe.app [--keep-app]" >&2
    exit 2
fi
sdk_app="$(cd -- "$1" && pwd)"
codesign --verify --deep --strict "$sdk_app"

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
work_dir="$(mktemp -d /private/tmp/spaceglance-native-auth.XXXXXXXX)"
trap 'rm -rf -- "$work_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export CLANG_MODULE_CACHE_PATH="$work_dir/cache"
app="$work_dir/SpaceGlanceNativeAuthProbe.app"
contents="$app/Contents"
mkdir -p "$contents"/{Frameworks,MacOS,Resources}
cp "$probe_dir/native-auth/Info.plist" "$contents/Info.plist"
cp "$sdk_app/Contents/Frameworks/libsession_probe.dylib" "$contents/Frameworks/"
shopt -s nullglob
for bundle in "$sdk_app/Contents/Resources/"*.bundle; do
    ditto "$bundle" "$contents/Resources/${bundle##*/}"
done
test -d "$contents/Resources/GoogleSignIn_GoogleSignIn.bundle"

executable="$contents/MacOS/native-auth-probe"
xcrun --sdk macosx clang -arch "$(uname -m)" -mmacosx-version-min=12.0 \
    -fobjc-arc -Wall -Wextra -Werror "$probe_dir/native-auth/"{main,Preflight,SDKSurface}.m \
    -framework AppKit -framework AuthenticationServices -framework Security \
    -L"$contents/Frameworks" -lsession_probe -Wl,-rpath,@executable_path/../Frameworks \
    -o "$executable"

for binary in "$executable" "$contents/Frameworks/libsession_probe.dylib"; do
    build_version="$(xcrun vtool -show-build "$binary")"
    printf '%s\n' "$build_version"
    grep -Eq '^[[:space:]]*minos 12\.0[[:space:]]*$' <<< "$build_version"
done
xcrun otool -L "$executable"
"$executable" --self-test

expect_blocked() {
    local expected="$1" actual
    shift
    if actual="$("$executable" "$@" 2>&1)" || [[ "$actual" != "$expected" ]]; then
        printf 'FAIL expected %s\n' "$expected" >&2
        exit 1
    fi
    printf 'PASS %s\n' "$expected"
}

# These cases use only the noninteractive entry point and temporary synthetic inputs.
usage="USAGE --self-test | --check google|apple | --live apple | --live google --google-sdk-storage-unused --chrome-deviatech"
expect_blocked "$usage" --live google
expect_blocked "$usage" --live google --google-sdk-storage-unused
expect_blocked "BLOCKED firebase_config_missing" --check google
expect_blocked "BLOCKED firebase_config_missing" --check apple
fixture_config="$contents/Resources/GoogleService-Info.plist"
fixture_profile="$contents/embedded.provisionprofile"
printf '<plist version="1.0"><dict/></plist>\n' > "$fixture_config"
expect_blocked "BLOCKED development_profile_missing" --check apple
printf 'synthetic profile\n' > "$fixture_profile"
expect_blocked "BLOCKED development_signature_required" --check google
unlink "$fixture_config"
unlink "$fixture_profile"

if [[ ${2:-} == --keep-app ]]; then
    output_dir="$(mktemp -d /private/tmp/spaceglance-native-auth-app.XXXXXXXX)"
    mv "$app" "$output_dir/"
    printf 'Native sign-in probe awaiting development signing: %s/%s\n' "$output_dir" "${app##*/}"
fi
