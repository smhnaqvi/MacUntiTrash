import { existsSync, mkdirSync, copyFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

export function client(config, identifier) {
  const id = config.CLIENT_ID;
  if (config.PROJECT_ID !== "spaceglance" || config.BUNDLE_ID !== identifier ||
      !config.API_KEY || !config.GOOGLE_APP_ID || !config.IS_SIGNIN_ENABLED ||
      !/^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(id) ||
      config.REVERSED_CLIENT_ID !== id.split(".").reverse().join(".")) {
    throw new Error("Use the SpaceGlance macOS Firebase client with Google Sign-In enabled.");
  }
  return { scheme: config.REVERSED_CLIENT_ID, id };
}

export function validateProfile(profile, team, identifier, direct) {
  const e = profile.Entitlements;
  if (!direct && e?.["com.apple.developer.aps-environment"] !== "production") {
    throw new Error("Enable Push Notifications and regenerate the macOS App Store distribution profile with production APNs.");
  }
  const app = team + "." + identifier;
  if (!profile.TeamIdentifier?.includes(team) || !(new Date(profile.ExpirationDate) > new Date()) ||
      profile.ProvisionedDevices || !!profile.ProvisionsAllDevices !== direct ||
      e?.["com.apple.application-identifier"] !== app ||
      e["com.apple.security.get-task-allow"] || e["get-task-allow"] ||
      !e["com.apple.developer.applesignin"]?.includes("Default") ||
      !e["keychain-access-groups"]?.some(g => g === app || g === team + ".*")) {
    throw new Error("Use a current distribution profile for this team and app with Sign in with Apple and Keychain access.");
  }
}

// plutil JSON cannot encode the dates or certificate data in a provisioning profile.
export function readProfile(path) {
  const xml = execFileSync("security", ["cms", "-D", "-i", resolve(path)]);
  const field = (name, format = "raw") => execFileSync("plutil",
    ["-extract", name, format, "-o", "-", "-"], { input: xml, encoding: "utf8" }).trim();
  const optional = (name) => {
    try { return JSON.parse(field(name, "json")); } catch { return undefined; }
  };
  return {
    TeamIdentifier: JSON.parse(field("TeamIdentifier", "json")),
    ExpirationDate: field("ExpirationDate"),
    Entitlements: JSON.parse(field("Entitlements", "json")),
    ProvisionedDevices: optional("ProvisionedDevices"),
    ProvisionsAllDevices: optional("ProvisionsAllDevices"),
  };
}

export function prepareAuth({ source, generated, identifier, plist, run, releaseAlerts }) {
  if (!source || !existsSync(source)) throw new Error("Set GOOGLE_SERVICE_INFO_PLIST to the Firebase Apple client plist.");
  const config = plist(source);
  const { scheme, id } = client(config, identifier);
  if (releaseAlerts && !config.GCM_SENDER_ID) throw new Error("Missing Firebase Messaging sender ID.");
  const sdk = join(generated, "sdk");
  mkdirSync(sdk, { recursive: true });
  run("bash", ["src-tauri/native-auth/build.sh", sdk]);
  copyFileSync(source, join(generated, "GoogleService-Info.plist"));
  const library = "libSpaceGlanceAuth.dylib";
  const bundles = readdirSync(sdk).filter(file => file.endsWith(".bundle"));
  if (!existsSync(join(sdk, library)) || !bundles.length) throw new Error("Missing native SDK resources.");
  writeFileSync(join(generated, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>FirebaseMessagingAutoInitEnabled</key><false/>
<key>SpaceGlanceReleaseAlerts</key>${releaseAlerts ? "<true/>" : "<false/>"}
<key>GIDClientID</key><string>${id}</string>
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>CFBundleURLSchemes</key><array><string>${scheme}</string></array>
</dict></array></dict></plist>`);
  return {
    scheme, library, bundles,
    resources: {
      "PrivacyInfo.xcprivacy": "PrivacyInfo.xcprivacy",
      ".appstore/GoogleService-Info.plist": "GoogleService-Info.plist",
      ...Object.fromEntries(bundles.map(b => [`.appstore/sdk/${b}/`, b + "/"])),
    },
    env: { ...process.env, SPACEGLANCE_AUTH_LIB: sdk, SPACEGLANCE_GOOGLE_SCHEME: scheme },
  };
}
