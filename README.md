# SpaceGlance

![SpaceGlance icon](src-tauri/icons/128x128.png)

SpaceGlance is a macOS utility for finding large folders, comparing file types and reviewing applications. Scan Mac shows accessible startup locations in read-only mode. Scan a Folder and Review an App open native pickers.

## Getting started

On macOS 12 or later, start with a small test folder. Select a chart segment to inspect it, then use File Types to locate specific files. Allocation shares use the listed items as their denominator. The startup capacity meter shows volume usage separately. Returning from Start restores the current results without starting another scan.

Open **SpaceGlance → About SpaceGlance** for the installed version, build and developer website. Use Escape or Command-W to close the panel.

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

## Local build and rollback

Set `GOOGLE_SERVICE_INFO_PLIST` to the absolute path of the SpaceGlance macOS Firebase client file. Run `npm run release:local` to check unsigned debug packaging without changing the version. This build cannot validate real sign-in. Plain Cargo debug builds deny protected commands when the native library is absent. The production release script links the Swift library and bundles the SDK resources. Never ship a debug build.

## Mac App Store build

Use the existing `com.deviatech.spaceglance` App ID with Sign in with Apple and Keychain access. Create a **Mac App Store Connect** provisioning profile, and install Apple Distribution and Mac Installer Distribution certificates. A full Xcode installation is required.

Follow the [publisher checklist](docs/mvp/08-TestFlight-Publisher-fa.md). Set `APPLE_BUILD_NUMBER`, `GOOGLE_SERVICE_INFO_PLIST`, `APPLE_TEAM_ID`, `APPLE_SIGNING_IDENTITY`, `APPLE_INSTALLER_SIGNING_IDENTITY`, and `APP_STORE_PROVISION_PROFILE` in your build environment, then run:

```bash
npm run release:app-store
```

This creates a sandboxed `.app` and signed `.pkg` under `src-tauri/target/release/bundle/macos/`. Confirm the bundle ID, signing, sandbox permissions, and scan/Trash behavior on a clean Mac before uploading the package to App Store Connect. For a standalone app, `npm run release:direct` uses a Developer ID Application identity and `DEVELOPER_ID_PROVISION_PROFILE` instead of the store profile and installer. Verify signing, notarization and stapling separately before distributing.
