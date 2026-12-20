// Run npm run dev and open /tests/scan-progress.html in a standalone browser.
import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
let mode = "";
let request = "",
  rejectScan: (reason: string) => void;
mockIPC(
  async (cmd, args) => {
    if (cmd === "scan_history") return { enabled: false };
    if (cmd === "startup_volume") return null;
    if (cmd === "run_scan") {
      mode = (args as { mode: string }).mode;
      request = (args as { request: string }).request;
      return new Promise((_, reject) => {
        rejectScan = reject;
      });
    }
    if (
      cmd === "stop_scan" &&
      (args as { request: string }).request === request
    ) {
      rejectScan("Scan stopped.");
      return;
    }
    throw Error("Unexpected IPC " + cmd);
  },
  { shouldMockEvents: true },
);

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const frame = () => new Promise(requestAnimationFrame);
async function waitFor(test: () => boolean, reason: string) {
  const end = performance.now() + 4000;
  while (!test()) {
    if (performance.now() > end) throw Error(reason);
    await frame();
  }
}
function assert(ok: boolean, reason: string) {
  if (!ok) throw Error(reason);
}
const field = (selector: string) => find(selector)?.textContent;
const bounds = () =>
  [
    "h1",
    ".scan-area",
    ".scan-track",
    ".scan-actions button",
    ".scan-volume",
    ".storage-track",
    ".location-count",
    ".scan-metrics",
  ].flatMap((selector) => {
    const { x, y, width, height } = find(selector)!.getBoundingClientRect();
    return [x, y, width, height];
  });
async function run() {
  localStorage.setItem(accessKey, JSON.stringify({ mode: "limited" }));
  await import("../src/main");
  await waitFor(() => !!find(".choice"), "Start missing");
  find('.choice[aria-label="Scan a Folder"]')!.click();
  await waitFor(() => !!request, "Folder request missing");
  const folderRequest = request;
  await emit("scan-started", { request, volume: null });
  await waitFor(() => field("h1") === "Scanning folder…", "Folder scan missing");
  assert(field(".scan-metrics dd") === "—", "Unreported progress shown as zero");
  await emit("scan-progress", { request, path: "/Fixture", examined: 0, skipped: 0 });
  await waitFor(() => field(".scan-metrics dd") === "0", "Measured zero missing");
  find(".scan-actions button")!.click();
  await waitFor(() => field("h1") === "Scan canceled", "Folder cancel failed");
  const start = () => [...document.querySelectorAll<HTMLButtonElement>(
    'nav [aria-label="Start"]:enabled',
  )].find((button) => button.offsetWidth > 0);

  await waitFor(() => !!start(), "Start action unavailable");
  start()!.click();
  await waitFor(() => !!find(".choice"), "Start did not reopen");
  const mac = [...document.querySelectorAll<HTMLButtonElement>(".choice")].find(
    (b) => b.textContent?.includes("Scan Mac"),
  )!;
  mac.click();
  await waitFor(() => request !== folderRequest && field("h1") === "Preparing scan…", "Preparing missing");
  assert(find(".active-scan .home-sphere canvas") && find(".toolbar nav .home-settings"),
    "Scan left the shared layout");
  const before = bounds(),
    first = request;
  const volume = {
    total: 1024 ** 3 * 500,
    used: 1024 ** 3 * 350,
    available: 1024 ** 3 * 100,
  };
  await emit("scan-started", { request, volume });
  await waitFor(() => field("h1") === "Scanning Mac…", "Scanning missing");
  const path = "/Fixture/" + "elongated-segment/".repeat(80) + "Current";
  assert(
    !find(".scan-track")!.hasAttribute("aria-valuenow"),
    "Unknown queue reported a fraction",
  );
  const event = {
    request,
    path,
    examined: 1234567,
    skipped: 2345,
    allocated: 8 * 1024 ** 3,
    handled: 2,
    locations: 8,
  };
  await emit("scan-progress", event);
  await waitFor(() => field(".scan-area") === path, "Progress missing");
  assert(
    field(".scan-metrics dd") === "1,234,567" &&
      field(".scan-volume dd") === "500 GiB",
    "Counts or capacity missing",
  );
  assert(
    field(".scan-area bdi") === "/Current" &&
      find(".scan-area")?.title === path &&
      !find(".scan-area")!.closest("[aria-live], [role=status]"),
    "Path presentation",
  );
  assert(
    find(".location-track")?.getAttribute("aria-valuenow") === "2" &&
      find(".location-track")?.getAttribute("aria-valuemax") === "8" &&
      find(".location-track span")?.style.width === "25%" &&
      find(".storage-track span")?.style.width === "70%" &&
      field(".scan-metrics > div:nth-child(2) dd") === "8 GiB",
    "Location, allocation or capacity denominators changed",
  );
  assert(
    bounds().every((v, i) => Math.abs(v - before[i]) <= 1),
    "Layout moved",
  );
  assert(
    find(".scan-actions button")!.getBoundingClientRect().bottom <= innerHeight,
    "Cancel clipped",
  );
  find(".scan-actions button")!.click();
  await waitFor(() => field("h1") === "Scan canceled", "Cancel failed");
  find(".scan-actions button")!.click();
  await waitFor(
    () => request !== first && field("h1") === "Preparing scan…",
    "Restart failed",
  );
  await emit("scan-started", { request: first, volume });
  await emit("scan-progress", event);
  await frame();
  assert(
    field("h1") === "Preparing scan…" &&
      field(".scan-metrics dd") === "0" &&
      field(".scan-volume dd") === "—" &&
      !find(".location-track") &&
      field(".scan-metrics > div:nth-child(2) dd") === "—" &&
      field(".scan-area") !== path,
    "Stale scan leaked into restart",
  );
  await emit("scan-started", { request, volume: null });
  await waitFor(
    () => field(".scan-volume dd") === "Unavailable",
    "Unavailable capacity missing",
  );
  const activeRequest = request;
  async function navigate(name: string) {
    const target = () => [...document.querySelectorAll<HTMLButtonElement>(
      'nav [aria-label="' + name + '"]',
    )].find((button) => button.offsetWidth && !button.disabled);

    await waitFor(() => !!target(), "Navigation locked: " + name);
    target()!.click();
  }
  assert(find(".workspace")!.scrollWidth <= find(".workspace")!.clientWidth,
    "Long paths overflowed the scan");
  await navigate("Start");
  await waitFor(() => !!find("#scan-title"), "Cannot leave Mac scan");
  await emit("scan-progress", { ...event, request, examined: 123 });
  find('.choice[aria-label="Scan Mac"]')!.click();
  await waitFor(() => field(".scan-metrics dd") === "123", "Progress lost");
  assert(request === activeRequest, "Started duplicate scan");
  await navigate("Review an App");
  await waitFor(() => !!find("dialog .actions .primary"), "Missing switch prompt");
  find("dialog .actions button")!.click();
  await waitFor(() => !find("dialog"), "Cannot keep scanning");
  assert(request === activeRequest && field("h1") === "Scanning Mac…", "Scan interrupted");
  await navigate("Scan a Folder");
  await waitFor(() => !!find("dialog .actions .primary"), "Missing folder prompt");
  find("dialog .actions .primary")!.click();
  await waitFor(() => mode === "folder" && request !== activeRequest, "Switch failed");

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
