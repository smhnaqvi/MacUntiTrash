// Standalone browser only. Manually release each IPC to exercise slow native responses.
import { mockIPC } from "@tauri-apps/api/mocks";
import type { View } from "../src/model";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
const root = "/Fixture";
const view: View = {
  session: 11, root, folder: root, app: null, bundlePresent: false, library: null,
  rows: ["A", "B"].map((name) => ({
    name, path: root + "/" + name, bytes: 8192, category: "File", reason: "Synthetic",
    browse: false, selectable: true, partial: 0, sensitive: false,
  })),
  skipped: 0, links: 0, omitted: [], note: "",
};

const requests: string[][] = [];
let accept: (bytes: number) => void;
let reject: (error: Error) => void;
let cancelPicker: () => void;
let outstanding = 0;
let expectReceipt = false;
const unexpected: string[] = [];
mockIPC(async (cmd, payload) => {
  const args = payload as { mode: string; session: number; paths: string[] };
  if (cmd === "scan_history") return { enabled: false };
  if (cmd === "startup_volume") return null;
  if (cmd === "run_scan" && args.mode === "folder") return view;
  if (cmd === "run_scan" && args.mode === "app")
    return new Promise<null>((resolve) => { cancelPicker = () => resolve(null); });
  if (cmd === "trash_paths" && expectReceipt && args.paths.join() === "/Fixture/A") {
    expectReceipt = false;
    return {
      view: { ...view, session: 12, rows: [view.rows[1]] },
      receipt: { count: 1, bytes: 8192, results: [{ path: "/Fixture/A", bytes: 8192, error: null, inPlace: false }] },
    };
  }
  if (cmd === "selection_bytes" && args.session === view.session) {
    requests.push(args.paths);
    if (++outstanding > 1) unexpected.push("parallel validation");
    return new Promise<number>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    }).finally(() => { outstanding--; });
  }
  unexpected.push(cmd);
  throw Error(cmd);
}, { shouldMockEvents: true });

function assert(ok: unknown, reason: string) {
  if (!ok) throw Error(reason);
}
async function until(test: () => unknown, reason: string) {
  const deadline = performance.now() + 3000;
  while (!test()) {
    if (performance.now() > deadline) throw Error(reason);
    await new Promise(requestAnimationFrame);
  }
}
const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
async function run() {
  await import("../src/main");
  await until(() => find(".choice"), "Missing Start");
  const app = find('.choice[aria-label="Review an App"]')!;
  app.focus();
  app.click();
  await until(() => app.disabled, "Picker did not start");
  cancelPicker();
  await until(() => !app.disabled, "Picker did not cancel");
  await new Promise(requestAnimationFrame);
  const focusRestored = document.activeElement === app;

  find('.choice[aria-label="Scan a Folder"]')!.click();
  await until(() => find("input"), "Missing fixture");
  const [a, b] = document.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  const review = find(".selection-actions .primary")!;
  a.click();
  b.click();
  await until(() => requests.length === 1, "First validation missing");
  assert(a.checked && b.checked, "Rapid second selection dropped");
  assert(review.disabled, "Review enabled before native validation");
  accept(8192);
  await until(() => requests.length === 2, "Latest validation missing");
  assert(requests[1].join() === "/Fixture/A,/Fixture/B" && review.disabled, "Stale validation won");
  accept(12288); // Shared blocks make the native total smaller than the sum.
  await until(() => !review.disabled, "Review stayed disabled");
  review.click();
  await until(() => find("dialog"), "Review did not open");
  const dialog = find("dialog")!;
  assert(dialog.querySelector(".review-summary")?.textContent?.includes("12 KiB"), "Missing checked total");
  assert(document.activeElement === dialog.querySelector(".actions button"), "Cancel should have focus");
  assert(dialog.querySelectorAll("li").length === 2 && dialog.textContent?.includes("12 KiB"), "Wrong review");
  find("dialog .actions button")!.click();
  await until(() => !find("dialog"), "Review did not close");

  b.click();
  a.click();
  a.click();
  b.click();
  assert(a.checked && b.checked, "Repeated toggles lost");
  accept(8192);
  await until(() => requests.length === 4, "Missing intermediate deselection");
  assert(!requests[3].length, "Retained identity was not released");
  accept(0);
  await until(() => requests.length === 5, "Missing reselection");
  assert(requests[4].join() === "/Fixture/A", "Wrong reselected path");
  accept(8192);
  await until(() => requests.length === 6, "Missing final toggle");
  assert(requests[5].join() === "/Fixture/A,/Fixture/B", "Wrong final set");
  reject(Error("Selection unavailable"));
  await until(() => find('[role="alert"]'), "Missing validation error");
  assert(a.checked && !b.checked && !review.disabled, "Did not restore last accepted selection");
  b.click();
  find(".selection-actions .quiet")!.click();
  accept(12288);
  await until(() => requests.length === 8, "Clear lost");
  assert(!requests[7].length && review.disabled, "Clear must validate the empty set");
  accept(0);
  await until(() => !outstanding && !find("input:checked"), "Selection survived Clear");
  a.click();
  await until(() => outstanding === 1, "Receipt fixture not validated");
  accept(8192);
  await until(() => !review.disabled, "Receipt fixture review unavailable");
  review.click();
  await until(() => find("dialog .danger"), "Missing review action");
  expectReceipt = true;
  find("dialog .danger")!.click();
  await until(() => find(".receipt-summary button"), "Missing recovery help");
  const help = find(".receipt-summary button")!;
  help.click();
  await until(() => find("dialog .original-paths"), "Missing original paths");
  assert(find("dialog .path")?.textContent === "/Fixture/A" && find("dialog")?.textContent?.includes("Put Back")
    && find("dialog")?.textContent?.includes("drag") && !find("dialog .danger"), "Incomplete Finder instructions");
  find("dialog .actions button")!.click();
  await until(() => document.activeElement === help, "Recovery help lost focus");
  assert(!unexpected.length, unexpected.join());
  assert(focusRestored, "Cancel lost Review an App focus");
}
const result = document.querySelector("output")!;
run().then(
  () => { result.value = "PASS"; },
  (error) => { result.value = "FAIL " + error; },
).finally(() => { result.hidden = false; });
