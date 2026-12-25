// Publisher only. Without --validate or --send this never reads credentials or uses the network.
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

function version(value) {
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(value)) {
    throw Error("Use a public version like 0.1.9 and list older versions with --from 0.1.7,0.1.8");
  }
  return value.split(".").map(Number);
}

export function releasePlan(args) {
  const { values } = parseArgs({ args, options: {
    from: { type: "string" }, version: { type: "string" },
    send: { type: "boolean" }, validate: { type: "boolean" },
  } });
  if (values.send && values.validate) throw Error("Choose either --validate or --send.");
  const target = version(values.version);
  const messages = [...new Set((values.from ?? "").split(","))].map(installed => {
    const source = version(installed);
    const index = source.findIndex((part, i) => part !== target[i]);
    if (index < 0 || source[index] >= target[index]) throw Error("Only older versions can receive this alert.");
    return {
      topic: "spaceglance-mac-" + installed,
      notification: {
        title: "SpaceGlance " + values.version + " is available",
        body: "Open the Mac App Store to update SpaceGlance.",
      },
      data: { releaseVersion: values.version },
      apns: { headers: {
        "apns-push-type": "alert", "apns-priority": "10",
        "apns-collapse-id": "spaceglance-release",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 86400),
      } },
    };
  });
  return { mode: values.send ? "send" : values.validate ? "validate" : "preview", messages };
}

export async function publish(args, request = fetch, env = process.env) {
  const plan = releasePlan(args);
  if (plan.mode === "preview") return plan;
  const token = env.FCM_ACCESS_TOKEN?.trim();
  if (!token) throw Error("Set FCM_ACCESS_TOKEN to a short-lived Google OAuth access token.");
  for (const message of plan.messages) {
    const response = await request("https://fcm.googleapis.com/v1/projects/spaceglance/messages:send", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ validate_only: plan.mode === "validate", message }),
    });
    if (!response.ok) throw Error(message.topic + " failed with FCM HTTP " + response.status);
    const result = await response.json();
    if (plan.mode === "send" && !result.name) throw Error("No FCM acknowledgement for " + message.topic);
    console.log(message.topic, plan.mode === "validate" ? "Validated" : "Accepted by FCM", result.name ?? "");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const preview = await publish(process.argv.slice(2));
    if (preview) console.log(JSON.stringify(preview, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
