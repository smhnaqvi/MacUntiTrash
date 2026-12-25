#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

import { prepareAuth, validateProfile, readProfile } from "./auth-build.mjs";

const local = process.argv.includes("--local");
const direct = process.argv.includes("--direct");
const buildNumber = process.env.APPLE_BUILD_NUMBER;
const root = resolve(import.meta.dirname, "..");
const tauriDir = join(root, "src-tauri");
const generated = join(tauriDir, ".appstore");
const identifier = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8")).identifier;
const {
  APPLE_TEAM_ID: team,
  APPLE_SIGNING_IDENTITY: appIdentity,
  APPLE_INSTALLER_SIGNING_IDENTITY: installerIdentity,
  APP_STORE_PROVISION_PROFILE: storeProfile,
  DEVELOPER_ID_PROVISION_PROFILE: directProfile,
} = process.env;

const profile = direct ? directProfile : storeProfile;
function fail(message) {
  console.error(message);
  process.exit(1);
}
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
  if (result.status !== 0) fail(`${command} failed`);
}
function plist(path) {
  const result = spawnSync("plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" });
  if (result.status !== 0) fail(`Cannot inspect ${path}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}
if (!local) {
  if (!/^[A-Z0-9]{10}$/.test(team ?? "")) fail("Set APPLE_TEAM_ID to your 10-character Apple Team ID.");
  if (!/^[a-zA-Z0-9.-]+$/.test(identifier) || !identifier.includes(".")) fail("Set a valid bundle identifier in tauri.conf.json.");
  if (!appIdentity || (!direct && !installerIdentity)) fail("Set APPLE_SIGNING_IDENTITY and APPLE_INSTALLER_SIGNING_IDENTITY.");
  if (!profile || !existsSync(profile)) fail(direct ? "Set DEVELOPER_ID_PROVISION_PROFILE." : "Set APP_STORE_PROVISION_PROFILE.");
  if (!/^[1-9]\d{0,3}(\.\d{1,2}){0,2}$/.test(buildNumber ?? "")) fail("Set APPLE_BUILD_NUMBER to an unused numeric build number.");
  validateProfile(readProfile(profile), team, identifier, direct);
}
const xcode = "/Applications/Xcode.app/Contents/Developer";
if (!process.env.DEVELOPER_DIR && existsSync(join(xcode, "usr/bin/xcodebuild"))) {
  process.env.DEVELOPER_DIR = xcode;
}
run("xcodebuild", ["-version"]);
mkdirSync(generated, { recursive: true });
const auth = prepareAuth({ source: process.env.GOOGLE_SERVICE_INFO_PLIST, generated, identifier, plist, run, releaseAlerts: !local && !direct });
if (!local) {
  copyFileSync(profile, join(generated, "embedded.provisionprofile"));
  writeFileSync(join(generated, "Entitlements.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.app-sandbox</key><true/>
  <key>com.apple.security.files.user-selected.read-write</key><true/>
  <key>com.apple.security.files.bookmarks.app-scope</key><true/>
  ${direct ? "" : "<key>com.apple.developer.aps-environment</key><string>production</string>"}
  <key>com.apple.security.network.client</key><true/>
  <key>com.apple.developer.applesignin</key><array><string>Default</string></array>
  <key>keychain-access-groups</key><array><string>${team}.${identifier}</string></array>
  <key>com.apple.application-identifier</key><string>${team}.${identifier}</string>
  <key>com.apple.developer.team-identifier</key><string>${team}</string>
</dict></plist>
  `);
  run("plutil", ["-lint", join(generated, "Entitlements.plist")]);
}
writeFileSync(join(generated, "tauri.conf.json"), JSON.stringify({
  app: {
    security: {
      csp: {
        "default-src": "'self'",
        "connect-src": "ipc: http://ipc.localhost",
        "img-src": "'self' data:",
        "style-src": "'self' 'unsafe-inline'",
      },
    },
  },
  bundle: {
    targets: ["app"],
    resources: auth.resources,
    macOS: {
      bundleVersion: local ? undefined : buildNumber,
      infoPlist: ".appstore/Info.plist",
      frameworks: [`.appstore/sdk/${auth.library}`],
      entitlements: local ? undefined : ".appstore/Entitlements.plist",
      files: local ? undefined : { "embedded.provisionprofile": ".appstore/embedded.provisionprofile" },
    },
  },
}, null, 2) + "\n");
run("npm", ["run", "tauri", "build", "--", ...(local ? ["--debug", "--no-sign"] : []), "--bundles", "app", "--config", "src-tauri/.appstore/tauri.conf.json"], auth.env);
const app = join(tauriDir, local ? "target/debug/bundle/macos/SpaceGlance.app" : "target/release/bundle/macos/SpaceGlance.app");
const pkg = join(tauriDir, "target/release/bundle/macos/SpaceGlance.pkg");
if (!local) {
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const signedEntitlements = join(generated, "signed-entitlements.plist");
  rmSync(signedEntitlements, { force: true });
  run("codesign", ["-d", "--xml", "--entitlements", signedEntitlements, app]);
  const entitlements = plist(signedEntitlements);
  if (!direct && entitlements["com.apple.developer.aps-environment"] !== "production") {
    fail("Signed App Store build is missing production APNs.");
  }
  if (entitlements["com.apple.security.app-sandbox"] !== true ||
      entitlements["com.apple.security.files.user-selected.read-write"] !== true ||
      entitlements["com.apple.security.files.bookmarks.app-scope"] !== true ||
      entitlements["com.apple.security.network.client"] !== true ||
      !entitlements["com.apple.developer.applesignin"]?.includes("Default") ||
      !entitlements["keychain-access-groups"]?.includes(`${team}.${identifier}`) ||
      entitlements["com.apple.application-identifier"] !== `${team}.${identifier}`) {
    fail("Signed app is missing the required sandbox or file access entitlements.");
  }
}
const info = plist(join(app, "Contents", "Info.plist"));
if (info.FirebaseMessagingAutoInitEnabled !== false || info.SpaceGlanceReleaseAlerts !== (!local && !direct)) {
  fail("Unexpected push notification configuration.");
}
if (info.CFBundleIdentifier !== identifier || (!local && info.CFBundleVersion !== buildNumber) ||
    !info.CFBundleURLTypes?.some(t => t.CFBundleURLSchemes?.includes(auth.scheme))) {
  fail("Signed app bundle identifier does not match tauri.conf.json.");
}
if (!existsSync(join(app, "Contents", "Resources", "PrivacyInfo.xcprivacy"))) {
  fail("Signed app is missing the disk space privacy manifest.");
}
for (const resource of ["GoogleService-Info.plist", ...auth.bundles]) {
  if (!existsSync(join(app, "Contents", "Resources", resource))) fail("Missing " + resource);
}
const dylib = join(app, "Contents", "Frameworks", auth.library);
if (!existsSync(dylib)) fail("Missing native authentication library.");
if (local) {
  console.log("Unsigned local packaging check passed. This build cannot verify live sign-in.");
  process.exit(0);
}
run("codesign", ["--verify", "--strict", dylib]);
if (direct) {
  console.log("Developer ID app built. Verify notarization and staple before distribution.");
  process.exit(0);
}
run("xcrun", ["productbuild", "--sign", installerIdentity, "--component", app, "/Applications", pkg]);
run("pkgutil", ["--check-signature", pkg]);
console.log(`Created ${pkg}`);
