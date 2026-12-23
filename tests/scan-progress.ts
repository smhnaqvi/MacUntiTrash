// Run npm run dev and open /tests/scan-progress.html in a standalone browser.
import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
let scans = 0, stops = 0, request = "";
let rejectScan: (reason: string) => void;
let complete: (value: unknown) => void;
let stopFails = false;
let rejectStop: (reason: string) => void;
mockIPC(async (cmd, args) => {
  if (cmd === "scan_history") return { enabled: false };
  if (cmd === "startup_volume") return null;
  if (cmd === "run_scan") {
    scans++;
    request = (args as { request: string }).request;
    return new Promise((resolve, reject) => {
      rejectScan = reject;
      complete = resolve;
    });
  }
  if (cmd === "stop_scan" && (args as { request: string }).request === request) {
    stops++;
    if (stopFails) return new Promise((_, reject) => { rejectStop = reject; });
    // Completion is intentionally independent from the stop acknowledgement.
    return;
  }
  throw Error("Unexpected IPC " + cmd);
}, { shouldMockEvents: true });

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const frame = () => new Promise(requestAnimationFrame);
async function waitFor(test: () => boolean, reason: string, timeout = 4000) {
  const end = performance.now() + timeout;
  while (!test()) {
    if (performance.now() > end) throw Error(reason);
    await frame();
  }
}
function assert(ok: boolean, reason: string) {
  if (!ok) throw Error(reason);
}
const field = (selector: string) => find(selector)?.textContent;
const groupName = ".scan-folder-label bdi";
function textWidth(node: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().width;
}
const bounds = () =>
  ["h1", ".scan-area", ".scan-actions button", ".scan-metrics"].flatMap((selector) => {
    const { x, y, width, height } = find(selector)!.getBoundingClientRect();
    return [x, y, width, height];
  });
const cancel = async () => {
  find(".scan-actions button")!.click();
  await waitFor(() => !!find("dialog"), "Missing cancellation prompt");
  assert(document.activeElement?.textContent === "Keep Scanning", "Unsafe default");
  const stop = find("dialog .actions .secondary")!;
  stop.click();
  stop.click();
};
async function run() {
  localStorage.setItem(accessKey, JSON.stringify({ mode: "limited" }));
  // Hold listener registration until a user has confirmed cancellation.
  const ipc = (window as Window & { __TAURI_INTERNALS__: {
    invoke: (cmd: string, ...args: unknown[]) => Promise<unknown>;
  }}).__TAURI_INTERNALS__;
  const invoke = ipc.invoke;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  ipc.invoke = async (cmd, ...args) => {
    if (cmd === "plugin:event|listen") await gate;
    return invoke(cmd, ...args);
  };
  await import("../src/main");
  await waitFor(() => !!find(".choice"), "Start missing");
  find('.choice[aria-label="Scan Mac"]')!.click();
  await waitFor(() => field("h1") === "Preparing scan…", "No pre-dispatch feedback");
  await cancel();
  ipc.invoke = invoke;
  release();
  await waitFor(() => !!find(".choice"), "Cancelled request remained active after registration");
  assert(scans === 0 && stops === 0, "Cancelled before dispatch but sent a native command");
  const canvas = find("canvas");
  find('.choice[aria-label="Scan a Folder"]')!.click();
  await waitFor(() => !!request, "Folder request missing");
  await emit("scan-started", { request, volume: null });
  await waitFor(() => field("h1") === "Scanning folder…", "Folder scan missing");
  assert(field(".scan-metrics dd") === "—", "Unreported progress shown as zero");
  assert(!find(".scan-folder-stage"), "Folder appeared before the first path");
  await emit("scan-progress", { request, path: "/", examined: 0, skipped: 0, group: { path: "/", allocated: 0 } });
  const examined = ".scan-metrics div:nth-child(2) dd";
  await waitFor(() => field(examined) === "0", "Measured zero missing");
  assert(!find(".scan-folder-stage"), "Root displayed a folder label");
  const folderGroup = { path: "/Fixture One ", allocated: 4096 };
  await emit("scan-progress", { request, path: folderGroup.path + "/", examined: 10, skipped: 0, allocated: 0, group: folderGroup });
  await waitFor(() => field(examined) === "10", "Folder progress missing");
  assert(field(".scan-metrics dd") === "—", "Initial allocation counter is not a measurement");
  assert(!find(".scan-folder-stage"), "Unsettled group appeared");
  let internal = 0;
  const repeats = window.setInterval(() => {
    internal++;
    void emit("scan-progress", { request, path: folderGroup.path + "/child" + internal, examined: 10, skipped: 1,
      group: { ...folderGroup, allocated: 4096 + internal } });
  }, 120);
  try {
    await waitFor(() => field(groupName) === "Fixture One ", "Child paths or allocation samples delayed the stable group");
  } finally {
    window.clearInterval(repeats);
  }
  assert(field(".scan-folder-size") === "4 KiB" && field(".scan-metrics dd") === "—",
    "Folder group allocation replaced the legacy Measured metric");
  const singleSpaceWidth = textWidth(find(groupName)!);
  const nested = folderGroup.path + "/Projects/Temporary";
  await emit("scan-progress", { request, path: nested, examined: 10, skipped: 0,
    group: { path: nested, allocated: 0 } });
  await waitFor(() => field(".scan-area") === nested, "Current path fell behind the folder label");
  await emit("scan-progress", { request, path: "/Fixture One /", examined: 10, skipped: 0, group: folderGroup });
  await waitFor(() => field(".scan-area") === "/Fixture One /", "Returning path missing");
  await new Promise(resolve => window.setTimeout(resolve, 1050));
  await frame();
  assert(!find(".scan-folder-stage"), "Returning from a nested group replayed its parent");
  await emit("scan-progress", { request, path: "/Fixture  One /", examined: 11, skipped: 0,
    group: { path: "/Fixture  One ", allocated: 0 } });
  await waitFor(() => field(groupName) === "Fixture  One ", "Repeated spaces missing");
  assert(textWidth(find(groupName)!) > singleSpaceWidth + 1,
    "Repeated spaces collapsed visually");
  await emit("scan-progress", { request, path: "/  /", examined: 12, skipped: 0,
    group: { path: "/  ", allocated: 0 } });
  await waitFor(() => field(groupName) === "␠␠", "All-space folder label looked empty");
  const reportsPath = "/" + " ".repeat(80) + "Reports";
  await emit("scan-progress", { request, path: reportsPath, examined: 13, skipped: 0,
    group: { path: reportsPath, allocated: 0 } });
  await waitFor(() => field(groupName) === "␠×80 Reports", "Leading spaces hid the folder name");
  const reportsLabel = find(groupName)!;
  assert(reportsLabel.scrollWidth <= reportsLabel.clientWidth + 1, "Reports label was clipped");
  await emit("scan-progress", { request, path: "/", examined: 13, skipped: 0 });
  await waitFor(() => !find(".scan-folder-stage"), "Returning to root kept the folder label");
  await emit("scan-progress", { request, path: "/Top\u2028Level", examined: 14, skipped: 0 });
  await waitFor(() => field(".scan-area") === "/Top⏎Level", "Single-component path label broke across lines");
  assert(!find(".scan-folder-stage"), "A sample without a group displayed a guessed name");
  await cancel();
  await waitFor(() => stops === 1 && field("h1") === "Cancelling…", "Folder cancellation missing");
  assert(!find(".scan-folder-stage"), "Folder stayed visible after cancellation");
  rejectScan("Scan stopped.");
  await waitFor(() => !!find(".choice"), "Folder cancel failed");
  const mac = find('.choice[aria-label="Scan Mac"]')!;
  mac.click();
  mac.click();
  await waitFor(() => scans === 2 && field("h1") === "Preparing scan…", "Preparing missing");
  assert(canvas === find("canvas") && !!find(".toolbar nav .home-settings"), "Scan left shared layout");
  assert(!find(".choice, .source-button, [data-source], .last-scan"), "Competing action during scan");
  // Measure after the entry transition. Progress must not replay that transition.
  await waitFor(() => !find(".pane")?.style.transform, "Entry transition never settled");
  const before = bounds(), first = request;
  const volume = {
    total: 1024 ** 3 * 500,
    used: 1024 ** 3 * 350,
    available: 1024 ** 3 * 100,
  };
  await emit("scan-started", { request, volume });
  await waitFor(() => field("h1") === "Scanning…", "Scanning missing");
  const path = "/Fixture/" + "elongated-segment/گزارش/".repeat(80) + "Current";
  const ring = '[role="progressbar"]';
  assert(!find(ring)!.hasAttribute("aria-valuenow"), "Unknown queue reported a fraction");
  const event = {
    request, path, examined: 1234567, skipped: 2345,
    allocated: 8 * 1024 ** 3, handled: 2, locations: 8,
    group: { path: "/Fixture/elongated-segment", allocated: 0 },
  };
  await emit("scan-progress", { ...event, allocated: 0, path: "/Empty", group: null });
  await waitFor(() => field(".scan-metrics dd") === "0 B", "Measured zero was suppressed");
  await emit("scan-progress", event);
  await waitFor(() => field(".scan-area") === path, "Progress missing");
  assert(!find(".scan-folder-stage"), "Group appeared before the path settled");
  assert(field(examined) === "1,234,567" && field(".scan-metrics dd") === "8 GiB", "Metrics missing");
  assert(field(".scan-area bdi") === "/Current" && find(".scan-area")?.title === path &&
    !find(".scan-area")!.closest("[aria-live], [role=status]"), "Path presentation");
  assert(find(ring)?.getAttribute("aria-valuenow") === "2" &&
    find(ring)?.getAttribute("aria-valuemax") === "8" &&
    find(".ring circle:last-child")?.getAttribute("stroke-dasharray") === "25 75" &&
    field("figcaption")!.includes("20% disk space available"), "Denominators changed");
  assert(bounds().every((v, i) => Math.abs(v - before[i]) <= 1), "Layout moved");
  assert(find(".scan-actions button")!.getBoundingClientRect().bottom <= innerHeight, "Cancel clipped");
  assert(find(".workspace")!.scrollWidth <= find(".workspace")!.clientWidth, "Long paths overflowed");
  const pathButton = find(".scan-area")!;
  const { left, right, height } = pathButton.getBoundingClientRect();
  const inset = innerWidth >= 960 ? 12 : 8;
  assert(height >= 32 &&
    find(".scan-area span")!.getBoundingClientRect().left >= left + inset - 0.5 &&
    find(".scan-area bdi")!.getBoundingClientRect().right <= right - inset + 0.5,
    "Long path touched the control edge");
  const longName = "/" + "گزارش Current\nDated\r\nHistorical\u2028".repeat(28) + "2026";
  const displayName = "گزارش Current⏎Dated⏎Historical⏎".repeat(28) + "2026";
  const longGroup = { path: "/Fixture/Projects\u2029Middle" + longName, allocated: 2 * 1024 ** 3 };
  const longPath = longGroup.path + longName;
  await emit("scan-progress", { ...event, path: longPath, group: longGroup });
  await waitFor(() => field(".scan-area") === "/Fixture/Projects⏎Middle/" + displayName + "/" + displayName,
    "Path label omitted a line break marker");
  const final = find(".scan-area bdi")!;
  assert(final.scrollWidth > final.clientWidth && final.getBoundingClientRect().right <= right - inset + 0.5 &&
    pathButton.title === longPath && pathButton.getAttribute("aria-label") === "Current folder " + longPath &&
    bounds().every((v, i) => Math.abs(v - before[i]) <= 1),
    "Long final component broke truncation or layout");
  await waitFor(() => field(groupName) === displayName, "Stable long group name missing");
  const folderStage = find(".scan-folder-stage")!;
  const folderName = find(groupName)!;
  const stageBounds = folderStage.getBoundingClientRect();
  const nameBounds = folderName.getBoundingClientRect();
  assert(folderStage.getAttribute("aria-hidden") === "true" && getComputedStyle(folderStage).pointerEvents === "none" &&
    folderName.scrollWidth > folderName.clientWidth && field(".scan-folder-size") === "2 GiB",
    "Long group label did not truncate or display its independent measurement");
  assert(nameBounds.left >= stageBounds.left && nameBounds.right <= stageBounds.right &&
    nameBounds.top >= stageBounds.top && nameBounds.bottom <= stageBounds.bottom,
    "Long group name overflowed the sphere");
  pathButton.focus();
  pathButton.click();
  await waitFor(() => !!find("dialog"), "Missing details");
  assert(field("dialog bdi") === longPath && field("dialog dl bdi") === longGroup.path &&
    field("dialog dt") === "Measured so far" && field("dialog dd") === "2 GiB" &&
    field("dialog dl div:last-child dt") === "Folder" &&
    getComputedStyle(find("dialog dl div:last-child dt")!).flexShrink === "0",
    "Details omitted the current path or group measurement");
  await emit("scan-progress", { ...event, path: longPath, group: { ...longGroup, allocated: 3 * 1024 ** 3 } });
  await waitFor(() => field("dialog dd") === "3 GiB", "Group details did not update in place");
  assert(find(".scan-folder-stage") === folderStage && field(".scan-folder-size") === "3 GiB",
    "Updated allocation replayed the reading or left a stale number");
  find("dialog .actions button")!.click();
  await waitFor(() => !find("dialog") && document.activeElement === pathButton, "Details focus did not return");
  document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
  await waitFor(() => !!find("dialog"), "Escape did not ask first");
  find("dialog .actions button")!.click();
  await waitFor(() => !find("dialog"), "Cannot keep scanning");
  assert(scans === 2 && stops === 1 && request === first, "Duplicate or interrupted scan");
  stopFails = true;
  await cancel();
  await waitFor(() => stops === 2 && field("h1") === "Cancelling…", "Stop was not pending");
  assert(find(".scan-folder-stage") === folderStage && getComputedStyle(folderStage).visibility === "hidden",
    "Cancel replaced the live group or left it visible");
  await waitFor(() => !find(".scan-folder-stage"), "The reading did not expire during cancellation", 5500);
  rejectStop("Stop failed");
  await waitFor(() => stops === 2 && !!find(".scan-actions button:enabled") &&
    !!field(".notice")?.includes("Stop failed"), "Stop error missing");
  await new Promise(resolve => window.setTimeout(resolve, 950));
  await frame();
  assert(!find(".scan-folder-stage"), "Failed cancellation replayed an expired group reading");
  stopFails = false;
  await cancel();
  await waitFor(() => stops === 3 && field("h1") === "Cancelling…", "Stop retry failed");
  rejectScan("Scan stopped.");
  await waitFor(() => !!find(".choice"), "Cancel failed");
  find('.choice[aria-label="Scan Mac"]')!.click();
  await waitFor(() => request !== first && field("h1") === "Preparing scan…", "Restart failed");
  await emit("scan-started", { request: first, volume });
  await emit("scan-progress", event);
  await frame();
  assert(field("h1") === "Preparing scan…" && field(examined) === "—" &&
    !find(ring)?.hasAttribute("aria-valuenow") && field(".scan-metrics dd") === "—" &&
    field(".scan-area") !== path, "Stale scan leaked into restart");
  await cancel();
  await waitFor(() => field("h1") === "Cancelling…", "Missing pending cancellation");
  assert(stops === 3, "Stop sent before engine start");
  await emit("scan-started", { request, volume: null });
  await emit("scan-started", { request, volume: null });
  await waitFor(() => stops === 4, "Queued stop not delivered");
  assert(field("figcaption")!.includes("capacity unavailable"), "Unavailable capacity missing");
  rejectScan("Fixture failed");
  await waitFor(() => !!find(".notice .primary"), "No recovery from failure");
  const failed = request;
  find(".notice .primary")!.click();
  await waitFor(() => scans === 4 && failed !== request, "Retry did not start a new scan");
  await emit("scan-started", {request, volume});
  await emit("scan-progress", {...event, request, examined: 123});
  await emit("scan-progress", {...event, request: failed});
  await waitFor(() => field(examined) === "123", "Progress lost");
  await cancel();
  await waitFor(() => stops === 5, "Stop missing");
  await emit("scan-settings", null);
  await waitFor(() => !!find("dialog"), "Settings missing");
  assert(!find("dialog input"), "Scan allowed scope changes");
  complete({ session: 3, root: "/", folder: "/", app: null, rows: [], links: 14, skipped: 128,
    volume, note: "", omitted: [], scanSummary: { allocated: 42, examined: 123, seconds: 1 } });
  await waitFor(() => !!find("#result-heading"), "Real completion lost during cancellation");
  assert(document.activeElement?.textContent === "Done", "Background result stole focus");
  find("dialog .actions button")!.click();
  await waitFor(() => document.activeElement === find("#result-heading"), "Result focus missing");
  assert(field("#result-heading") === "42 B" && field("footer")!.includes("142 skipped") &&
    canvas === find("canvas") && scans === 4 && !find(".scan-folder-stage"), "Result, canvas or count changed");
  find(".rescan")!.click();
  await waitFor(() => scans === 5 && !!find("#progress-heading"), "Rescan missing");
  await emit("scan-started", { request, volume });
  await waitFor(() => field("h1") === "Scanning…", "Rescan did not start");
  rejectScan("Rescan failed");
  await waitFor(() => !!find(".notice .primary"), "Rescan recovery missing");
  await frame();
  assert(document.activeElement === find(".notice .primary") && field("#result-heading") === "42 B",
    "Previous results stole focus from Try Again");
}
const result = document.querySelector("output")!;
const accessKey = "spaceglance.scanAccess.v1";
const oldAccess = localStorage.getItem(accessKey);
run()
  .then(
    () => (result.value = "PASS"),
    (error) => (result.value = "FAIL " + error),
  )
  .finally(() => {
    if (oldAccess === null) localStorage.removeItem(accessKey);
    else localStorage.setItem(accessKey, oldAccess);
    result.hidden = false;
  });
