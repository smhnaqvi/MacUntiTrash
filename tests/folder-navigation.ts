// Run npm run dev and open /tests/folder-navigation.html in a desktop browser.
// This exercises the real App with synthetic IPC only. Rust tests count the corresponding walks.
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Row, View } from "../src/model";

interface Args {
  mode?: string;
  path?: string;
  preserve?: string[];
  paths?: string[];
}
const calls: { cmd: string; args: Args }[] = [];
let session = 0,
  root = "/",
  current = "/";
let releaseLoad: (() => void) | undefined;
let holdNext = false;
function snapshot(): View {
  const names =
    current === root ? ["Albums", "Exports"] : ["Notes.txt", "Draft.txt"];
  const rows: Row[] = names.map((name, i) => ({
    path: (current === "/" ? "" : current) + "/" + name,
    name,
    bytes: current === root && i === 1 ? 0 : 8192 >> i,
    category: current === root ? "Folder" : "File",
    reason: "Synthetic navigation fixture",
    browse: current === root,
    selectable: root !== "/" && current !== root,
    partial: current === root && i === 0 ? 1 : 0,
    skippedLinks: current === root && i === 0 ? 1 : 0,
    sensitive: false,
  }));
  return {
    session: ++session,
    root,
    folder: current,
    app: null,
    bundlePresent: false,
    library: null,
    rows,
    skipped: current === root ? 1 : 0,
    links: current === root ? 1 : 0,
    omitted: [],
    note: "",
  };
}
if ("__TAURI_INTERNALS__" in window) {
  throw Error("Run this synthetic test in a standalone browser.");
}
mockIPC(
  async (cmd, payload) => {
    const args = payload as Args;
    calls.push({ cmd, args });
    switch (cmd) {
      case "run_scan":
        if (args.mode === "mac") current = root = "/";
        else if (args.mode === "folder") current = root = "/Fixture";
        else if (args.mode !== "refresh")
          throw Error("Unexpected scan: " + args.mode);
        return snapshot();
      case "prepare_folder":
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => {
            releaseLoad = resolve;
          });
        }
        return;
      case "activate_folder":
        current = args.path!;
        return snapshot();
      case "stop_scan":
        return;
      case "selection_bytes":
        return args.paths!.length * 8192;
      default:
        throw Error("Unexpected IPC: " + cmd);
    }
  },
  { shouldMockEvents: true },
);

const frame = () => new Promise(requestAnimationFrame);
async function until<T>(
  read: () => T,
  message: string,
): Promise<NonNullable<T>> {
  const start = performance.now();
  do {
    const value = read();
    if (value) return value;
    await frame();
  } while (performance.now() - start < 4000);
  throw Error(message);
}
function assert(value: unknown, message: string) {
  if (!value) throw Error(message);
}
const heading = () => document.querySelector("h1")?.textContent;
const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (el) => el.offsetWidth && el.textContent?.trim() === text && !el.disabled,
  );
async function click(text: string) {
  (await until(() => button(text), "Missing control: " + text)).click();
}
async function open(path: string) {
  (
    await until(
      () =>
        document.querySelector<HTMLButtonElement>(
          '[data-inspect-path="' + path + '"]',
        ),
      "Missing " + path,
    )
  ).click();
  await click("Open Folder");
}
async function back(parent: string) {
  (
    await until(
      () =>
        document.querySelector<HTMLButtonElement>(
          '[aria-label="Up to ' + parent + '"]',
        ),
      "Missing Back",
    )
  ).click();
}
const at = (name: string) =>
  until(() => heading() === name, "Expected " + name);
const scans = () =>
  calls.filter((c) => c.cmd === "run_scan").map((c) => c.args.mode);
const activations = () => calls.filter((c) => c.cmd === "activate_folder");
async function hold(path: string) {
  holdNext = true;
  await open(path);
  const resolve = await until(() => releaseLoad, "No pending folder request");
  releaseLoad = undefined;
  assert(
    !document.querySelector(".scan-screen"),
    "Folder load replaced current results",
  );
  return resolve;
}
async function run() {
  await import("../src/main");
  const mac = await until(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>(".choice")].find(
        (b) => b.querySelector("strong")?.textContent === "Scan Mac",
      ),
    "Missing Scan Mac",
  );
  mac.click();
  await at("Storage overview");
  for (const [name, storage, coverage] of [
    ["Albums", "8 KiB allocated", "2 entries skipped"],
    ["Exports", "0 B allocated", "No entries skipped"],
  ]) {
    const opener = document.querySelector<HTMLButtonElement>(
      '[data-inspect-path="/' + name + '"]',
    )!;
    opener.click();
    const sheet = await until(
      () => document.querySelector("dialog[open]"),
      "Folder details missing",
    );
    assert(
      document.activeElement?.textContent === "Close",
      "Unsafe initial focus",
    );
    assert(
      sheet.querySelector(".folder-size")?.textContent === storage &&
        sheet.textContent?.includes(coverage),
      "Wrong folder measurement or coverage",
    );
    assert(
      [...sheet.querySelectorAll(".actions button")]
        .map((b) => b.textContent)
        .join() === "Close,Show in Finder,Open Folder",
      "Folder actions missing or duplicated",
    );
    await click("Close");
    await until(
      () => document.activeElement === opener,
      "Focus did not return to inspected row",
    );
  }
  assert(
    !activations().length && !calls.some((c) => c.cmd === "selection_bytes"),
    "Inspection navigated or selected",
  );
  for (const name of ["Albums", "Exports", "Albums"]) {
    await open("/" + name);
    await at(name);
    await back("/");
    await at("Storage overview");
    assert(
      document.activeElement?.getAttribute("data-inspect-path") === "/" + name,
      "Return focus lost",
    );
  }
  assert(
    scans().join() === "mac" && activations().length === 6,
    "Browsing invoked a scan",
  );

  // A new destination wins even if a previous preparation completes afterwards.
  const first = await hold("/Albums");
  await open("/Exports");
  await at("Exports");
  first();
  await frame();
  assert(
    heading() === "Exports" && activations().length === 7,
    "Old navigation activated",
  );
  await click("Scan Coverage");
  await click("Scan again");
  await at("Exports");
  await until(() => scans().length === 2, "Refresh did not invoke native scan");
  await back("/");
  await at("Storage overview");
  const second = await hold("/Albums");
  if (!button("Scan a Folder")) await click("Sidebar");
  await click("Scan a Folder");
  await at("Fixture");
  second();
  await frame();
  assert(
    heading() === "Fixture" && activations().length === 8,
    "Old scope activated",
  );

  await open("/Fixture/Albums");
  await at("Albums");
  const checkbox = document.querySelector<HTMLInputElement>(
    "input[type=checkbox]",
  )!;
  checkbox.click();
  await until(() => checkbox.checked, "Check not retained");
  await click("Allocated size");
  await back("Fixture");
  await at("Fixture");
  await open("/Fixture/Exports");
  await at("Exports");
  await back("Fixture");
  await at("Fixture");
  await open("/Fixture/Albums");
  await at("Albums");
  assert(
    button("Size: smallest first") &&
      document.querySelector(
        'input[aria-label="Check /Fixture/Albums/Notes.txt"]:checked',
      ),
    "Sort or checked path lost",
  );
  assert(
    document.querySelector("footer")?.textContent?.includes("8 KiB allocated"),
    "Allocated total changed",
  );
  assert(
    activations()
      .slice(-4)
      .every((c) => c.args.preserve?.join() === "/Fixture/Albums/Notes.txt"),
    "Picks were not carried across navigation",
  );
  await click("Scan Coverage");
  await click("Scan again");
  await until(
    () => !document.querySelector("input:checked") && heading() === "Albums",
    "Explicit refresh kept old selection",
  );
  assert(
    scans().join() === "mac,refresh,folder,refresh",
    "Unexpected full scan",
  );
}
const output = document.querySelector("output")!;
run()
  .then(() => {
    output.value = "PASS";
  })
  .catch((error) => {
    output.value = "FAIL " + error;
  })
  .finally(() => {
    output.hidden = false;
  });
