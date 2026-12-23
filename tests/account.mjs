import test from "node:test";
import assert from "node:assert/strict";
import { build } from "vite";
const output = await build({ configFile: false, logLevel: "error", build: {
  write: false, minify: false, lib: { entry: "src/account.ts", formats: ["es"] },
} });
const { Session } = await import("data:text/javascript;base64," + Buffer.from(output[0].output[0].code).toString("base64"));

test("Strict Mode restores once and sign-in needs a supported provider", async () => {
  const actions = [];
  const session = new Session(async action => {
    actions.push(action);
    return { signedIn: true };
  });
  const [first, second] = await Promise.all([session.run("restore"), session.run("restore")]);
  assert.deepEqual(actions, ["restore"]);
  assert.equal(first.signedIn, false);
  assert.equal(second.signedIn, false);
});
test("blocked or cancelled first login never unlocks local scans", async () => {
  for (const error of ["offline", "cancelled", "conflict", "failed", "deletionPending"]) {
    const session = new Session(async () => ({ signedIn: false, error }));
    assert.deepEqual(await session.run("apple"), { signedIn: false, error });
  }
  const unreachable = new Session(async () => { throw new Error("IPC"); });
  assert.equal((await unreachable.run("restore")).signedIn, false);
});
test("poll cannot restore an old user after sign-out", async () => {
  const calls = [];
  const session = new Session(async action => {
    calls.push(action);
    return action === "signOut" ? { signedIn: false } : { signedIn: true, provider: "apple" };
  });
  const seen = [];
  const stop = session.subscribe(value => seen.push(value.signedIn));
  await Promise.all([session.run("status"), session.run("signOut"), session.run("status")]);
  stop();
  assert.deepEqual(calls, ["status", "signOut"]);
  assert.deepEqual(seen, [true, false]);
});
test("duplicate sign-ins share one request", async () => {
  let count = 0;
  const session = new Session(async () => {
    count++;
    return { signedIn: true, provider: "google" };
  });
  const results = await Promise.all([session.run("google"), session.run("apple")]);
  assert.equal(count, 1);
  assert.deepEqual(results.map(r => r.provider), ["google", "google"]);
});
