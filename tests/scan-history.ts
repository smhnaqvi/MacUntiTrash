import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import type { HistoryStatus } from "../src/ScanHistory";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
const key = "spaceglance.scanAccess.v1";
const old = localStorage.getItem(key);
const status: HistoryStatus = { enabled: null };
let scans = 0, saves = 0, session = 0;
const last = {stamp: Date.now() - 7200000, allocated: 415644000000, examined: 6021203, skipped: 146135, storage: 192937984};
mockIPC(async (cmd, args) => {
  if (cmd === "startup_volume") return {name: "Fixture HD", total: 495000000000, used: 480000000000, available: 15000000000};
  if (cmd === "scan_history") {
    const {enabled, clear} = args as {enabled?: boolean; clear: boolean};
    if (typeof enabled === "boolean") status.enabled = enabled;
    if (clear || enabled === false) delete status.last;
    return {...status};
  }
  if (cmd === "save_scan") {
    if (!status.enabled) throw Error("No consent");
    saves++;
    status.last = last;
    return {...status};
  }
  if (cmd === "run_scan" || cmd === "restore_scan") {
    if (cmd === "run_scan") scans++;
    return {session: ++session, root: "/", folder: "/", app: null, rows: [], links: 0,
      skipped: 0, note: "", omitted: [], scanSummary: {...last, seconds: 180},
      canSave: cmd === "run_scan", savedAt: cmd === "restore_scan" ? last.stamp : undefined};
  }
  throw Error(cmd);
}, {shouldMockEvents:true});

const find = (s:string) => document.querySelector<HTMLButtonElement>(s);
async function wait(test: () => unknown, message: string) {
  const end = performance.now() + 3500;
  while (!test()) {
    if (performance.now() > end) throw Error(message);
    await new Promise(requestAnimationFrame);
  }
}
async function click(s: string) {
  await wait(() => find(s)?.matches(":enabled"), s);
  find(s)!.click();
  await new Promise(requestAnimationFrame);
}
async function run() {
  localStorage.setItem(key, JSON.stringify({mode:"limited",folders:[]}));
  await import("../src/main");
  await wait(() => find("#scan-title")?.textContent === "Fixture HD", "Missing startup name");
  if (find(".home-sphere strong")?.textContent !== "3% available" || find(".home-glass button") || scans)
    throw Error("Unexpected capacity or restore action before saving");
  await click(".home-settings");
  await wait(() => find("dialog"), "Home Settings unavailable");
  await click("dialog .actions button");
  await wait(() => !find("dialog"), "Settings did not close");
  await click('.choice[aria-label="Scan Mac"]');
  await wait(() => find("dialog"), "Missing consent");
  if (saves || document.activeElement?.textContent !== "Don’t Save") throw Error("Unsafe default");
  await click("dialog .primary");
  await wait(() => saves === 1, "Not saved");
  await click('[data-source="start"]');
  await wait(() => find(".last-scan .tertiary"), "Saved scan link missing");
  await click(".home-glass button");
  await wait(() => find(".allocation-note small")?.textContent?.includes("Saved scan"), "Missing history banner");
  if (scans !== 1 || find(".selection-bar")) throw Error("Restore scanned or enabled Trash");
  await click(".rescan");
  await wait(() => saves === 2, "Rescan did not replace snapshot");
  await emit("scan-settings", null);
  await click(".history-settings input");
  await click("dialog .primary");
  await click("dialog .actions button");
  if (!status.last) throw Error("Cancel deleted history");
  await click("dialog .primary");
  await click("dialog .danger");
  await wait(() => !find("dialog"), "Settings did not close");
  if (status.enabled || status.last) throw Error("History not cleared");
  await click('[data-source="start"]');
  if (find(".last-scan")) throw Error("Stale summary");
  await click('.choice[aria-label="Scan Mac"]');
  await wait(() => find("#result-heading"), "Scan after opt-out failed");
  if (saves !== 2 || find("dialog")) throw Error("Repeated prompt or save after opt-out");
  await emit("scan-settings", null);
  await click(".history-settings input");
  await click("dialog .primary");
  await click('[data-source="start"]');
  await click('.choice[aria-label="Scan Mac"]');
  await wait(() => saves === 3, "Opt-in from Settings not applied");
  await emit("scan-settings", null);
  await click('input[value="full"]');
  await click("dialog .primary");
  await click("dialog .danger");
  await wait(() => !find("dialog") && find(".start"), "Scope change did not clear view");
  if (status.last || !status.enabled || find(".last-scan")) throw Error("Saved results survived scope change");
}
const result = document.querySelector("output")!;
run().then(() => { result.value = "PASS"; }, error => { result.value = "FAIL " + error; })
  .finally(() => {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    result.hidden = false;
  });
