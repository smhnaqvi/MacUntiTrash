import test from "node:test";
import assert from "node:assert/strict";
import { client, validateProfile } from "../scripts/auth-build.mjs";

const team = "EXAMPLETEA";
const identifier = "com.deviatech.spaceglance";
const config = {
  BUNDLE_ID: identifier, PROJECT_ID: "spaceglance",
  API_KEY: "fixture", GOOGLE_APP_ID: "fixture", IS_SIGNIN_ENABLED: true,
  CLIENT_ID: "example.apps.googleusercontent.com", REVERSED_CLIENT_ID: "com.googleusercontent.apps.example",
};
const app = team + "." + identifier;
const profile = {
  ExpirationDate: "2099-01-01T00:00:00Z", TeamIdentifier: [team],
  Entitlements: {
    "com.apple.application-identifier": app,
    "com.apple.developer.aps-environment": "production",
    "com.apple.developer.applesignin": ["Default"],
    "keychain-access-groups": [team + ".*"],
  },
};
test("Firebase client must match the app and callback scheme", () => {
  assert.equal(client(config, identifier).scheme, config.REVERSED_CLIENT_ID);
  for (const field of Object.keys(config)) {
    assert.throws(() => client({ ...config, [field]: "" }, identifier));
  }
});
test("store and direct distribution require distinct profiles", () => {
  validateProfile(profile, team, identifier, false);
  const direct = { ...profile, ProvisionsAllDevices: true };
  validateProfile(direct, team, identifier, true);
  assert.throws(() => validateProfile(profile, team, identifier, true));
  assert.throws(() => validateProfile(direct, team, identifier, false));
  for (const override of [{ ExpirationDate: "2000-01-01" }, { ProvisionedDevices: ["test"] }, { TeamIdentifier: ["OTHER"] }])
    assert.throws(() => validateProfile({ ...profile, ...override }, team, identifier, false));
});
test("App Store builds require production macOS push, direct releases do not", () => {
  for (const environment of [undefined, "development"]) {
    const changed = { ...profile, Entitlements: { ...profile.Entitlements, "com.apple.developer.aps-environment": environment } };
    assert.throws(() => validateProfile(changed, team, identifier, false), /APNs/);
    validateProfile({ ...changed, ProvisionsAllDevices: true }, team, identifier, true);
  }
});
test("reject missing capabilities, mismatched identifiers and debug builds", () => {
  for (const override of [{ "keychain-access-groups": ["OTHER.*"] }, { "com.apple.developer.applesignin": [] },
    { "com.apple.application-identifier": team + ".*" }, { "com.apple.security.get-task-allow": true }])
    assert.throws(() => validateProfile({ ...profile, Entitlements: { ...profile.Entitlements, ...override } }, team, identifier, false));
});
