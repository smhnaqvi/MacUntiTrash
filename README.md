# SpaceGlance

![SpaceGlance icon](src-tauri/icons/128x128.png)

SpaceGlance helps you follow disk usage inside a chosen folder and review an application and its exact bundle-ID matches in a separately chosen user Library.

## What you can review

- Choose a folder with the native picker. Click a segment of the size chart to inspect its item, or open a folder to explore its children. Returning to a folder restores your position. The separate checkboxes keep a running Trash selection across folders. Symbolic links are skipped. Packages stay together.
- Look for Cargo incremental outputs inside a project. The review requires a manifest, the Cargo target cache signature, profile fingerprints and recognized compiler files. Moving the output can slow the next build. Stop active builds first.
- Choose an application bundle, then optionally grant access to a user Library. Review the bundle, exact-ID caches, preferences, application support and private containers independently. Shared groups and external helpers are outside this review. Check the publisher’s uninstall instructions.
- Nothing is preselected. Inspect the paths and consequences before confirming. The app checks the reviewed metadata again and reports each move or failure. Scan again to review changed items.
- Sizes are observed allocated file blocks. The selection total counts a hard-linked inode once. APFS clones and snapshots can share storage. Moving to Trash does not measure free space. Before emptying Trash, drag an item back in Finder or use Put Back if offered.

A native development build has been tested with synthetic files. An Apple Distribution signed, sandboxed App Store build still needs separate validation. The app processes scan results locally.

## Develop

Install Node.js, Rust, and Xcode Command Line Tools on macOS:

```bash
npm ci
npm run tauri dev
```

Check changes with `npm run build` and `cargo test --manifest-path src-tauri/Cargo.toml --locked`.

## Mac App Store build

Register `com.deviatech.spaceglance` in Apple Developer, create a **Mac App Store Connect** provisioning profile, and install Apple Distribution and Mac Installer Distribution certificates. A full Xcode installation is required.

Set `APPLE_TEAM_ID`, `APPLE_SIGNING_IDENTITY`, `APPLE_INSTALLER_SIGNING_IDENTITY`, and `APP_STORE_PROVISION_PROFILE` in your build environment, then run:

```bash
npm run release:app-store
```

This creates a sandboxed `.app` and signed `.pkg` under `src-tauri/target/release/bundle/macos/`. Confirm the bundle ID, signing, sandbox permissions, and scan/Trash behavior on a clean Mac before uploading the package to App Store Connect. `npm run release:local` is only for local, non-store builds.
