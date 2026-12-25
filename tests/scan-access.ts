import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
const storage = "spaceglance.scanAccess.v1";
const requests: { access: string; folders: string[] }[] = [];
let opened = 0;
let picks = 0;
let alerts = "off";
let nextAlert = "on";
mockIPC(async (cmd, payload) => {
  if (cmd === "account") {
    const {action} = payload as {action: string};
    if (action === "alertsOn") alerts = nextAlert;
    if (action === "alertsOff") alerts = "off";
    return { signedIn: true, provider: "apple", releaseAlerts: alerts };
  }
  if (cmd === "scan_history") return { enabled: false };
  if (cmd === "startup_volume") return null;
  if (cmd === "choose_scan_folders") return ++picks === 1 ? null : picks === 2 ? ["/Fixture/One", "/Fixture/Two"] : ["/Fixture/Two"];
  if (cmd === "open_disk_access") { opened++; return; }
  if (cmd === "run_scan") {
    requests.push(payload as typeof requests[number]);
    if (requests.length === 2) return {
      session: 2, root: "/", folder: "/", app: null, bundlePresent: false,
      rows: [], links: 0, skipped: 1, omitted: ["/Fixture/Two"], note: "",
      unavailableRoots: ["/Fixture/Two"], scanRoots: ["/Fixture/Two"],
    };
    return null;
  }
  throw Error(cmd);
}, { shouldMockEvents: true });

function assert(ok: unknown, reason: string) {
  if (!ok) throw Error(reason);
}
async function wait(test: () => unknown, reason: string) {
  const end = performance.now() + 3000;
  while (!test()) {
    if (performance.now() > end) throw Error(reason);
    await new Promise(requestAnimationFrame);
  }
}
const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
async function click(selector: string) {
  await wait(() => find(selector)?.matches(":enabled"), selector);
  find(selector)!.click();
  await new Promise(requestAnimationFrame);
}
const mac = '.choice[aria-label="Scan Mac"]';
const save = "dialog .actions .primary";
async function run() {
  localStorage.removeItem(storage);
  await import("../src/main");
  await click(mac);
  assert(!requests.length && find('input[value="limited"]:checked'), "First scan needs consent");
  await click("dialog .actions button");
  assert(!localStorage.getItem(storage) && !requests.length, "Cancel persisted");
  await click(mac);
  await click(save);
  await wait(() => requests.length === 1, "Missing limited scan");
  assert(requests[0].access === "limited" && !requests[0].folders.length, "Limited scope");
  assert(find('.toolbar [aria-label="Settings"]')?.offsetWidth, "Missing toolbar Settings");
  await click('nav [aria-label="Settings"]');
  const toggle = 'input[aria-describedby="release-status"]';
  assert(alerts === "off" && find(toggle + ":not(:checked)"), "Alerts require opt-in");
  await click(toggle);
  await wait(() => alerts === "on" && find(toggle + ":checked"), "Consent not reflected");
  await click(toggle);
  await wait(() => alerts === "off" && find(toggle + ":not(:checked)"), "Cannot opt out");
  for (const [response, expected] of [["denied", "System Settings"], ["retry", "retry"], ["pending", "Setting up"]]) {
    nextAlert = response;
    await click(toggle);
    await wait(() => find("#release-status")?.textContent?.includes(expected), "Missing status " + response);
    assert(Boolean(find(toggle + ":checked")) === (response !== "denied"), "Incorrect preference " + response);
    if (response !== "denied") await click(toggle);
  }
  assert(requests.length === 1, "Notifications started a scan");
  await click('input[value="custom"]');
  assert(find(save)?.disabled, "Empty custom selection");
  await click(".sheet-content > button");
  assert(find(save)?.disabled, "Picker cancellation");
  await click(".sheet-content > button");
  await click('.access-path button');
  assert(document.activeElement === find(".configure-access") &&
    find(".sheet-content [role=status]")?.textContent === "1 folder selected", "Removal feedback or focus missing");
  await click(save);
  assert(requests.length === 1, "Settings started scan");
  await click(mac);
  await wait(() => requests.length === 2, "Custom choice not remembered");
  assert(requests[1].access === "custom" && requests[1].folders.join() === "/Fixture/Two", "Wrong folders");
  await click(".notice button");
  assert(find(".access-path .warning"), "Unavailable folder not identified");
  await click(".sheet-content > button");
  assert(!find(".access-path .warning") && document.querySelectorAll(".access-path").length === 1,
    "Reselection must restore access without duplicating paths");
  await click(save);
  await emit("scan-settings", null);
  await wait(() => find('input[value="custom"]:checked'), "Native Settings missing");
  await click('input[value="full"]');
  assert(find(".sheet-content")?.textContent?.includes("choose the startup disk"), "Missing disk picker guidance");
  if (innerWidth >= 680 && innerHeight >= 420) {
    assert(find(".configure-access")!.getBoundingClientRect().bottom <=
      find(".sheet-content")!.getBoundingClientRect().bottom + 1, "Privacy shortcut below fold");
  }
  await click(".sheet-content > button");
  assert(opened === 1 && requests.length === 2, "Opening privacy settings triggered a scan");
  await click(save);
  await click(mac);
  await wait(() => requests.length === 3, "Full choice not remembered");
  assert(requests[2].access === "full" && !requests[2].folders.length, "Custom folders leaked");
  // A cancelled native disk picker returns null. Retry without changing the saved scope.
  await click(mac);
  await wait(() => requests.length === 4, "Cannot retry after cancelling disk access");
  assert(requests[3].access === "full" && !requests[3].folders.length, "Retry changed scope");
}
const result = document.querySelector("output")!;
const before = localStorage.getItem(storage);
run().then(() => { result.value = "PASS"; }, error => { result.value = "FAIL " + error; })
  .finally(() => {
    if (before === null) localStorage.removeItem(storage);
    else localStorage.setItem(storage, before);
    result.hidden = false;
  });
