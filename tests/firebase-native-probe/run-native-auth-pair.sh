#!/bin/bash
set -euo pipefail

usage() {
    echo "Usage: $0 --check APP | --live APP --google-sdk-storage-unused --chrome-deviatech" >&2
    exit 2
}

if [[ $# -eq 2 && "$1" == --check ]]; then
    live=false
elif [[ $# -eq 4 && "$1" == --live && "$3" == --google-sdk-storage-unused && "$4" == --chrome-deviatech ]]; then
    live=true
else
    usage
fi

app="$(cd -- "$2" && pwd)"
probe="$app/Contents/MacOS/native-auth-probe"
if [[ ! -x "$probe" ]]; then
    echo "BLOCKED native_auth_probe_missing" >&2
    exit 1
fi

# Preflight both providers before opening a window. Each live run is a fresh process.
"$probe" --check google
"$probe" --check apple
if [[ "$live" == true ]]; then
    "$probe" --live google --google-sdk-storage-unused --chrome-deviatech
    "$probe" --live apple
fi
