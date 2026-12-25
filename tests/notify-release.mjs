import test from "node:test";
import assert from "node:assert/strict";
import { publish, releasePlan } from "../scripts/notify-release.mjs";

const args = ["--version", "0.1.10", "--from", "0.1.9,0.1.9,0.1.8"];
test("preview deduplicates installations by version and makes no requests", async () => {
  const plan = await publish(args, () => assert.fail("unexpected network call"), {});
  assert.equal(plan.mode, "preview");
  assert.deepEqual(plan.messages.map(m => m.topic), ["spaceglance-mac-0.1.9", "spaceglance-mac-0.1.8"]);
  assert.equal(plan.messages[0].data.releaseVersion, "0.1.10");
  assert.equal(plan.messages[0].apns.headers["apns-push-type"], "alert");
});
test("reject non-public releases, unrelated topics and non-upgrades before sending", () => {
  for (const from of ["", "0.1.10", "0.2.0", "0.1.9,0.1.11", "foo", "0.1.9-beta", "0.1.09"]) {
    assert.throws(() => releasePlan(["--version", "0.1.10", "--from", from, "--send"]));
  }
  assert.throws(() => releasePlan([...args, "--send", "--validate"]));
  assert.throws(() => releasePlan([...args, "--unknown"]));
});
test("only explicit send permits delivery, validation stays dry", async () => {
  const mock = { FCM_ACCESS_TOKEN: "fixture" };
  for (const flag of ["--validate", "--send"]) {
    const calls = [];
    await publish([...args, flag], async (url, init) => {
      assert.equal(url, "https://fcm.googleapis.com/v1/projects/spaceglance/messages:send");
      calls.push(JSON.parse(init.body).validate_only);
      return Response.json({ name: "fixture" });
    }, mock);
    assert.deepEqual(calls, [flag === "--validate", flag === "--validate"]);
  }
  await assert.rejects(publish([...args, "--send"], () => assert.fail(), {}), /FCM_ACCESS_TOKEN/);
  await assert.rejects(publish([...args, "--send"], async () => new Response(null, {status: 403}), mock), /403/);
});
