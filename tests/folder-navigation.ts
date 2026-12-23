// Run npm run dev and open /tests/folder-navigation.html in a desktop browser.
// This exercises the real App with synthetic IPC only. Rust tests count the corresponding walks.
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Row, View } from "../src/model";

interface Args {
  mode?: string;
  path?: string;
  preserve?: string[];
  paths?: string[];
  reload?: boolean;
  typeItem?: string | null;
  request?: number;
  session?: number;
  restoreTypeItem?: string | null;
  focusOnly?: boolean;
}
const calls: { cmd: string; args: Args }[] = [];
let session = 0,
  root = "/",
  current = "/";
let releaseLoad: (() => void) | undefined;
let holdNext = false;
let unavailablePath: string | null = null;
let typeFixture = false;
let nestedFixture = false;
let paginationFixture = false;
let removeOnRefresh = false;
let removedItem = false;
let collisionFixture = false;
let startupFixture = false;
let startupManyTypes = false;
let changeListingOnRefresh = false;
let startupExtra = false;
let rejectValidation = false;
let rejectFocusOnce = false;
let invalidFocusOnce = false;
const folderCapturedAt = Date.UTC(2025, 0, 2, 12);
const typePaths = Array.from({ length: 32 }, (_, i) =>
  "/Fixture/Albums/Track-" + String(i).padStart(2, "0") + ".txt",
);
const localPaths = Array.from({ length: 31 }, (_, i) =>
  "/Fixture/Local-" + String(i).padStart(2, "0") + ".txt",
);
const nestedPaths = Array.from({ length: 31 }, (_, i) =>
  "/Fixture/Albums/Local-" + String(i).padStart(2, "0") + ".txt",
);
const firstItem = "/Fixture/Albums/First.txt";
const deepItem = "/Fixture/Albums/Deep/Final.txt";
function nestedSnapshot(): View {
  if (collisionFixture) {
    const folder = "/Fixture/File Types";
    const paths = current === root ? [folder] : current === folder
      ? [folder + "/First.txt", folder + "/Deep"] : [folder + "/Deep/Final.txt"];
    const rows: Row[] = paths.map((path) => ({
      path, name: path.split("/").pop()!, bytes: 8192,
      category: path.endsWith(".txt") ? "File" : "Folder",
      reason: "Synthetic navigation fixture", browse: !path.endsWith(".txt"),
      selectable: path.endsWith(".txt"), partial: 0, sensitive: false,
    }));
    return {
      session: ++session, root, folder: current, app: null, bundlePresent: false,
      library: null, rows, skipped: 0, links: 0, omitted: [], note: "",
      fileTypes: [{ label: "txt", bytes: 8192, count: 1,
        items: [{ path: folder + "/First.txt", bytes: 8192 }] }],
    };
  }
  const paths = current === root
    ? paginationFixture
      ? [...Array.from({ length: 100 }, (_, i) => "/Fixture/Row-" + String(i).padStart(3, "0") + ".txt"),
          "/Fixture/Albums", "/Fixture/Exports"]
      : [...localPaths, "/Fixture/Albums", "/Fixture/Exports"]
    : current === "/Fixture/Albums"
      ? [...nestedPaths, ...(removedItem ? [] : [firstItem]), "/Fixture/Albums/Deep"]
      : [deepItem];
  const items = current === root
    ? [...localPaths, ...(removedItem ? [] : [firstItem]), deepItem]
    : current === "/Fixture/Albums" ? [...nestedPaths, deepItem] : [deepItem];
  const rows: Row[] = paths.map((path) => {
    const browse = ["/Fixture/Albums", "/Fixture/Exports", "/Fixture/Albums/Deep"].includes(path);
    return {
      path, name: path.split("/").pop()!, bytes: 8192,
      category: browse ? "Folder" : "File", reason: "Synthetic navigation fixture",
      browse, selectable: !browse, partial: 0, sensitive: false,
    };
  });
  return {
    session: ++session, root, folder: current, app: null, bundlePresent: false,
    library: null, rows, skipped: 0, links: 0, omitted: [], note: "",
    fileTypes: [{ label: "txt", bytes: 8192 * items.length, count: items.length,
      items: items.map((path) => ({ path, bytes: 8192 })) }],
  };
}
function snapshot(): View {
  if (startupFixture) {
    const paths = current === "/" ? ["/Fixture"]
      : [...(removedItem ? [] : [firstItem]), ...(startupExtra ? ["/Fixture/Albums/Other.txt"] : [])];
    const startupItems = startupManyTypes ? [...nestedPaths, firstItem] : [firstItem];
    const rows: Row[] = paths.map((path) => ({
      path, name: path.split("/").pop()!, bytes: 8192,
      category: path === "/Fixture" ? "Folder" : "File",
      reason: "Synthetic startup fixture", browse: path === "/Fixture",
      selectable: path !== "/Fixture", partial: 0, sensitive: false,
    }));
    return {
      session: ++session, root, folder: current, app: null, bundlePresent: false,
      library: null, rows, skipped: 0, links: 0, omitted: [], note: "",
      fileTypes: current === "/" || !removedItem
        ? [{ label: "txt", bytes: 8192 * startupItems.length, count: startupItems.length,
            items: startupItems.map((path) => ({ path, bytes: 8192 })) }]
        : [],
    };
  }
  if (nestedFixture) return nestedSnapshot();
  const names = typeFixture && current === "/Fixture/Albums"
    ? typePaths.map((path) => path.split("/").pop()!)
    : current === root ? ["Albums", "Exports"] : ["Notes.txt", "Draft.txt"];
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
    fileTypes: typeFixture && current === root
      ? [{ label: "txt", bytes: 8192 * typePaths.length, count: typePaths.length,
          items: typePaths.map((path) => ({ path, bytes: 8192 })) }]
      : null,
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
      case "scan_history": return { enabled: false };
      case "startup_volume":
        return { total: 102400, used: 51200, available: 40960 };
      case "run_scan":
        if (args.mode === "mac") current = root = "/";
        else if (args.mode === "folder") current = root = "/Fixture";
        else if (args.mode !== "refresh")
          throw Error("Unexpected scan: " + args.mode);
        const changed = args.mode === "refresh" && (removeOnRefresh || changeListingOnRefresh);
        if (args.mode === "refresh" && removeOnRefresh) {
          removedItem = true;
          removeOnRefresh = false;
        }
        if (args.mode === "refresh" && changeListingOnRefresh) {
          startupExtra = true;
          changeListingOnRefresh = false;
        }
        return {
          ...snapshot(),
          ...(args.mode === "folder" ? { capturedAt: folderCapturedAt } : {}),
          ...(args.mode === "refresh" ? { refreshListingChanged: changed, capturedAt: Date.now() } : {}),
        };
      case "prepare_folder":
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => {
            releaseLoad = resolve;
          });
        }
        if (args.path === unavailablePath && !args.reload) return "reloadRequired";
        if (args.path === unavailablePath && args.reload) unavailablePath = null;
        return "ready";
      case "activate_folder":
        current = args.path!;
        return { ...snapshot(),
          ...(current === "/Fixture" && current === root ? { capturedAt: folderCapturedAt } : {}),
          ...(args.restoreTypeItem
          ? { typeFocusValid: args.restoreTypeItem !== firstItem || !removedItem }
          : {}) };
      case "validate_type_item":
        if (args.focusOnly) {
          if (rejectFocusOnce) {
            rejectFocusOnce = false;
            throw Error("Temporary validation failure.");
          }
          if (invalidFocusOnce) {
            invalidFocusOnce = false;
            return false;
          }
          return true;
        }
        if (rejectValidation) {
          rejectValidation = false;
          throw Error("File changed. Scan this folder again.");
        }
        return;
      case "stop_scan":
        return;
      case "reveal_in_finder":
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
const heading = () => {
  const current = document.querySelector(".breadcrumbs > :last-child bdi")?.textContent;
  return document.querySelector('[data-screen="overview"]') ? "Storage overview" : current;
};
const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (el) => el.offsetWidth && el.textContent?.trim() === text && !el.disabled,
  );
async function click(text: string) {
  (await until(() => button(text), "Missing control: " + text)).click();
}
async function control(selector: string) {
  (await until(() => document.querySelector<HTMLButtonElement>(selector + ":enabled"), selector)).click();
}
async function rescan() {
  await control(".rescan");
  await frame();
}
async function start() {
  await control('[data-source="start"]');
  await until(() => document.querySelector(".choice"), "Home did not open");
}
async function open(path: string) {
  const target = await until(
    () => document.querySelector<HTMLButtonElement>('[data-inspect-path="' + path + '"]'),
    "Missing " + path,
  );
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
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
    !document.querySelector(".active-scan"),
    "Folder load replaced current results",
  );
  return resolve;
}
async function run() {
  localStorage.setItem(accessKey, JSON.stringify({ mode: "limited" }));
  await import("../src/main");
  const mac = await until(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>(".choice")].find(
        (b) => b.querySelector("strong")?.textContent === "Scan Mac",
      ),
    "Missing Scan Mac",
  );
  await until(() => document.querySelector(".start [role=meter]")?.getAttribute("aria-valuenow") === "51200", "Start capacity missing");
  assert(!scans().length, "Start traversed the disk");
  mac.click();
  await at("Storage overview");
  const heights = [...document.querySelectorAll("tbody tr")].map(row => row.getBoundingClientRect().height);
  assert(heights.length === 2 && heights[0] === heights[1] && heights[0] <= 46,
    "Skipped entries changed the row height");
  const warningRow = document.querySelector('[data-inspect-path="/Albums"]')!.closest("tr")!;
  const clearRow = document.querySelector('[data-inspect-path="/Exports"]')!.closest("tr")!;
  assert(warningRow.querySelector(".status-cell")?.textContent?.includes("2 skipped") &&
    clearRow.cells[0].colSpan === 2 &&
    clearRow.cells[0].getBoundingClientRect().width > warningRow.cells[0].getBoundingClientRect().width,
    "A clear row did not reclaim the status space");
  for (const column of [".bytes", ".share-cell", ".info-cell"]) {
    const x = (row: HTMLTableRowElement) => row.querySelector(column)!.getBoundingClientRect().x;
    assert(Math.abs(x(warningRow) - x(clearRow)) <= 1, "Status changed alignment of " + column);
  }
  for (const [name, storage, coverage] of [
    ["Albums", "8 KiB allocated", "2 entries skipped"],
    ["Exports", "0 B allocated", "No entries skipped"],
  ]) {
    const opener = document.querySelector<HTMLButtonElement>(
      '[data-inspect-path="/' + name + '"]',
    )!;
    opener.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await frame();
    assert(!document.querySelector("dialog[open], aside.inspector") &&
      opener.hasAttribute("aria-current") && heading() === "Storage overview",
      "A single click should just select the row");
    const finder = opener.closest("tr")!.querySelector<HTMLButtonElement>(".row-finder")!;
    for (const [index, type] of ["click", "click", "dblclick"].entries()) {
      finder.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: index === 0 ? 1 : 2 }));
    }
    await frame();
    assert(calls.filter(c => c.cmd === "reveal_in_finder" && c.args.path === "/" + name).length === 1 &&
      !document.querySelector("dialog[open]") && heading() === "Storage overview",
      "Finder must reveal only the requested row once without navigating");
    const info = opener.closest("tr")!.querySelector<HTMLButtonElement>(".row-info")!;
    info.click();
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
    const path = sheet.querySelector<HTMLInputElement>(".folder-path");
    assert(path?.readOnly && path.value === "/" + name && sheet.textContent?.includes("read-only"),
      "Missing original path or read-only explanation");
    assert(sheet.querySelector(".folder-share")?.textContent === (name === "Albums" ? "100.0%" : "0.0%"),
      "Folder share does not match the listed allocation");
    assert(
      [...sheet.querySelectorAll(".actions button")]
        .map((b) => b.textContent)
        .join() === "Close,Show in Finder",
      "Folder actions missing or duplicated",
    );
    await click("Close");
    await until(
      () => document.activeElement === info,
      "Focus did not return to inspected row",
    );
  }
  assert(
    !activations().length && !calls.some((c) => c.cmd === "selection_bytes"),
    "Inspection navigated or selected",
  );
  for (const name of ["Albums", "Exports", "Albums"]) {
    if (name === "Exports") {
      // Native keyboard activation dispatches a click with detail zero.
      document.querySelector<HTMLButtonElement>('[data-inspect-path="/Exports"]')!.click();
    } else {
      await open("/" + name);
    }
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

  // Coverage is a view within the same session, with no extra scan.
  await control(".coverage-link");
  await until(() => document.getElementById("coverage-heading"), "Missing coverage");
  assert(!document.querySelector("dialog") &&
    document.querySelector(".coverage-pane h2")?.textContent === "2 entries skipped", "Wrong disk coverage");
  await click("Done");
  await until(() => document.activeElement?.classList.contains("coverage-link"), "Coverage focus not restored");
  assert(heading() === "Storage overview" && scans().length === 1, "Coverage navigated away");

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
  await rescan();
  await at("Exports");
  await until(() => scans().length === 2, "Refresh did not invoke native scan");
  assert(document.querySelector(".allocation-note small"), "Refreshed folder lacks its completion time");
  await back("/");
  await at("Storage overview");
  assert(!document.querySelector(".allocation-note small"),
    "Untimestamped original index inherited a child folder’s refresh time");
  const second = await hold("/Albums");
  await start();
  await control('.choice[aria-label="Scan a Folder"]');
  await at("Fixture");
  second();
  await frame();
  assert(
    heading() === "Fixture" && activations().length === 8,
    "Old scope activated",
  );
  const folderStamp = document.querySelector(".allocation-note small")?.textContent;
  assert(folderStamp?.includes("2025"), "Folder result did not use its capture time");

  await open("/Fixture/Albums");
  await at("Albums");
  const checkbox = document.querySelector<HTMLInputElement>(
    "input[type=checkbox]",
  )!;
  checkbox.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
  await frame();
  assert(!document.querySelector("dialog[open]") && !checkbox.checked,
    "Checkbox opened details or navigated");
  checkbox.click();
  await until(() => checkbox.checked, "Check not retained");
  const beforeStart = calls.length;
  const workspace = document.querySelector("main")!;
  workspace.scrollTop = 42;
  const top = workspace.scrollTop;
  await start();
  await click("Return to results");
  await at("Albums");
  assert(
    document.querySelector('input[aria-label="Check /Fixture/Albums/Notes.txt"]:checked') &&
      workspace.scrollTop === top &&
      !calls.slice(beforeStart).some(({cmd}) => ["run_scan", "prepare_folder", "activate_folder"].includes(cmd)),
    "Start lost position, selection or triggered traversal",
  );
  await control(".sort");
  await back("Fixture");
  await at("Fixture");
  assert(document.querySelector(".allocation-note small")?.textContent === folderStamp,
    "Cached folder lost its capture time on Back");
  await control(".coverage-link");
  await until(() => document.getElementById("coverage-heading"), "Missing cached scan coverage");
  assert(document.querySelector(".coverage-pane .scan-date")?.textContent === folderStamp,
    "Cached folder coverage lost its capture time");
  await click("Done");
  await at("Fixture");
  await open("/Fixture/Exports");
  await at("Exports");
  await back("Fixture");
  await at("Fixture");
  await open("/Fixture/Albums");
  await at("Albums");
  assert(
    document.querySelector('.sort[aria-pressed="true"]') &&
      document.querySelector(
        'input[aria-label="Check /Fixture/Albums/Notes.txt"]:checked',
      ),
    "Sort or checked path lost",
  );
  assert(
    document.querySelector(".selection-bar")?.textContent?.includes("8 KiB allocated"),
    "Allocated total changed",
  );
  assert(
    activations()
      .slice(-4)
      .every((c) => c.args.preserve?.join() === "/Fixture/Albums/Notes.txt"),
    "Picks were not carried across navigation",
  );
  await rescan();
  await until(
    () => !document.querySelector("input:checked") && heading() === "Albums",
    "Explicit refresh kept old selection",
  );
  assert(
    scans().join() === "mac,refresh,folder,refresh",
    "Unexpected full scan",
  );

  await back("Fixture");
  await at("Fixture");
  unavailablePath = "/Fixture/Albums";
  const before = { scans: scans().length, activations: activations().length };
  await open(unavailablePath);
  const scanFolder = await until(() => button("Scan Folder"), "Reload prompt missing");
  assert(document.activeElement === scanFolder, "Reload prompt focus missing");
  assert(
    scans().length === before.scans && activations().length === before.activations,
    "Evicted folder scanned or activated automatically",
  );
  await click("Cancel");
  await until(() => !button("Scan Folder"), "Reload prompt did not dismiss");
  assert(
    heading() === "Fixture" && document.activeElement?.id === "result-heading",
    "Cancel changed folder or lost focus",
  );
  assert(
    scans().length === before.scans && activations().length === before.activations,
    "Cancel scanned or activated",
  );
  await open(unavailablePath!);
  await click("Scan Folder");
  await at("Albums");
  const prepares = calls.filter((c) => c.cmd === "prepare_folder").slice(-3);
  assert(
    prepares.map((c) => c.args.reload).join() === "false,false,true" &&
      prepares.every((c) => c.args.path === "/Fixture/Albums"),
    "Explicit reload was not requested",
  );
  assert(
    scans().length === before.scans && activations().length === before.activations + 1,
    "Explicit reload used an unexpected scan or activation",
  );

  typeFixture = true;
  await back("Fixture");
  await at("Fixture");
  await click("File Types");
  (await until(
    () => document.getElementById("file-type-txt"),
    "File type category missing",
  )).click();
  await click("Next");
  const item = typePaths[30];
  const typeOpen = await until(
    () => document.querySelector<HTMLButtonElement>('[data-type-item="' + item + '"]'),
    "Second file type page missing",
  );
  const location = typeOpen.closest("li")!.querySelector("details")!;
  const toggle = location.querySelector("summary")!;
  toggle.click();
  assert(location.open && location.querySelector("p")?.textContent === item, "Full file path unavailable");
  toggle.click();
  assert(!location.open, "File path did not collapse");
  const scanCount = scans().length;
  (
    await until(
      () => document.querySelector<HTMLButtonElement>('[aria-label="Show ' + item + ' in Finder"]'),
      "Finder action missing",
    )
  ).click();
  await until(
    () => calls.some((c) => c.cmd === "reveal_in_finder" && c.args.path === item),
    "Finder action missing IPC",
  );
  assert(scans().length === scanCount, "Reveal invoked a scan");
  await until(() => !typeOpen.disabled, "Finder action did not finish");
  typeOpen.click();
  await at("Albums");
  const typePrepare = calls.filter((c) => c.cmd === "prepare_folder").slice(-1)[0];
  assert(
    typePrepare?.args.typeItem === item &&
      activations().slice(-1)[0]?.args.typeItem === item,
    "File type item context was not passed to navigation",
  );
  await click("Back to File Types");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === item,
    "File type focus was not restored",
  );
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2"),
    "File type category or page was not restored",
  );
  assert(scans().length === scanCount, "File type navigation invoked a scan");

  await control(".coverage-link");
  await until(() => document.getElementById("coverage-heading"), "Missing folder coverage");
  await click("Show Details");
  await click("Access Settings");
  await click("Cancel");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await until(() => document.activeElement?.classList.contains("coverage-link"), "Escape missed coverage opener");
  assert(heading() === "Fixture" && document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2") &&
    scans().length === scanCount, "Coverage changed the type page");

  document.querySelector<HTMLButtonElement>('[data-type-item="' + item + '"]')!.focus();
  const beforeResume = calls.length;
  document.querySelector<HTMLButtonElement>('[data-source="start"]')!.focus();
  await start();
  await click("Return to results");
  await at("Fixture");
  assert(
    document.activeElement?.getAttribute("data-type-item") === item &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2") &&
      !calls.slice(beforeResume).some(({cmd}) => ["run_scan", "prepare_folder", "activate_folder"].includes(cmd)),
    "Start lost File Types focus or reloaded the folder",
  );

  // Same-folder opens validate the original file identity before changing the view.
  nestedFixture = true;
  await click("Folders");
  await open("/Fixture/Albums");
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  async function typePage() {
    await click("File Types");
    (await until(() => document.getElementById("file-type-txt"), "Missing txt category")).click();
    await click("Next");
  }
  const typeButton = (path: string) =>
    until(
      () => document.querySelector<HTMLButtonElement>('[data-type-item="' + path + '"]'),
      "Missing type item " + path,
    );
  const validationCount = () => calls.filter((c) => c.cmd === "validate_type_item").length;
  await typePage();
  const local = localPaths[30];
  const beforeValidation = {
    validations: validationCount(), activations: activations().length, scans: scans().length,
  };
  rejectValidation = true;
  (await typeButton(local)).click();
  await until(() => document.querySelector('[role="alert"]')?.textContent?.includes("File changed"),
    "Stale file validation error missing");
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2") &&
      validationCount() === beforeValidation.validations + 1 &&
      activations().length === beforeValidation.activations &&
      scans().length === beforeValidation.scans,
    "Rejected validation changed the view or scanned",
  );
  (await typeButton(local)).click();
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === local,
    "Validated local file did not open",
  );
  const validation = calls.filter((c) => c.cmd === "validate_type_item").slice(-1)[0];
  assert(validation.args.typeItem === local && !!validation.args.session,
    "Local validation lacked item or session");

  // A delayed child preparation must not win after returning to the type list.
  const beforeDelayed = activations().length;
  const release = await hold("/Fixture/Albums");
  const stops = calls.filter((c) => c.cmd === "stop_scan").length;
  await click("Back to File Types");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === local,
    "Same-folder Back did not restore focus",
  );
  release();
  await frame();
  assert(
    heading() === "Fixture" && activations().length === beforeDelayed &&
      document.getElementById("file-types-heading")?.textContent === "txt" &&
      calls.filter((c) => c.cmd === "stop_scan").length === stops + 1,
    "Delayed child navigation overrode Back to File Types",
  );

  // Each jump retains its own category, page and focused item.
  (await typeButton(firstItem)).click();
  await at("Albums");
  await typePage();
  (await typeButton(deepItem)).click();
  await at("Deep");
  const crumbs = [...document.querySelectorAll(".breadcrumbs bdi")].map(crumb => crumb.textContent);
  assert(crumbs.join("/") === "Fixture/Albums/Deep" &&
    !document.querySelector('.breadcrumbs button[aria-label="Show parent folders"]') &&
    document.querySelectorAll(".breadcrumbs > .icon img").length === 2,
    "Three-segment path hid a parent or showed unnecessary overflow");
  await click("Back to File Types");
  await at("Albums");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === deepItem,
    "First nested Back did not restore focus",
  );
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2"),
    "First nested Back lost category or page",
  );
  await click("Back to File Types");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === firstItem,
    "Second nested Back did not restore focus",
  );
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2") &&
      scans().length === beforeValidation.scans,
    "Second nested Back lost category or page, or invoked a scan",
  );

  // Up follows the hierarchy; Back restores the previous visited folder.
  await click("Folders");
  await open("/Fixture/Albums");
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  const backToAlbums = await until(
    () => document.querySelector<HTMLButtonElement>('[aria-label="Back to folder Albums"]'),
    "Back to previous folder missing",
  );
  backToAlbums.click();
  await at("Albums");
  assert(
    !!document.querySelector('[aria-label="Up to Fixture"]') &&
      scans().length === beforeValidation.scans,
    "Back did not preserve Up or invoked a scan",
  );

  async function backTo(name: string) {
    (await until(
      () => document.querySelector<HTMLButtonElement>('[aria-label="Back to folder ' + name + '"]'),
      "Missing ordinary Back to " + name,
    )).click();
  }

  // A direct File Types jump retains ordinary history across each Up.
  await back("Fixture");
  await at("Fixture");
  await typePage();
  (await typeButton(deepItem)).click();
  await at("Deep");
  await back("Albums");
  await at("Albums");
  assert(!!button("Back to File Types"), "Type return disappeared after Up");
  await backTo("Deep");
  await at("Deep");
  await back("Albums");
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  await backTo("Albums");
  await at("Albums");
  await backTo("Deep");
  await at("Deep");
  await click("Back to File Types");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === deepItem,
    "Explicit type return lost its original focus",
  );
  assert(
    document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2") &&
      scans().length === beforeValidation.scans,
    "Direct type jump lost its page or invoked a scan",
  );

  // The first and second visits to A have independent page and focus positions.
  paginationFixture = true;
  await click("Folders");
  await open("/Fixture/Albums");
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  await click("Next");
  await until(
    () => document.querySelector('[data-inspect-path="/Fixture/Albums"]'),
    "Folder page 2 missing",
  );
  await open("/Fixture/Albums");
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  await click("Previous");
  await until(
    () => !document.querySelector('[data-inspect-path="/Fixture/Albums"]'),
    "Folder page 1 missing",
  );
  await backTo("Albums");
  await at("Albums");
  await backTo("Fixture");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === "/Fixture/Albums",
    "Back did not restore the first visit's page and focus",
  );
  assert(
    [...document.querySelectorAll(".pages")].some((el) => el.textContent?.includes("Page 2 of 2")) &&
      scans().length === beforeValidation.scans,
    "Back restored the wrong page or invoked a scan",
  );

  // Refresh expires type origins saved inside older normal Back visits.
  paginationFixture = false;
  await rescan();
  await until(() => !!button("File Types"), "Initial refresh did not finish");
  await typePage();
  (await typeButton(firstItem)).click();
  await at("Albums");
  await back("Fixture");
  await at("Fixture");
  removeOnRefresh = true;
  const refreshCount = scans().length;
  await rescan();
  await until(() => removedItem, "Refresh did not remove the fixture item");
  await until(() => !!button("File Types"), "Refresh did not finish");
  unavailablePath = "/Fixture/Albums";
  await backTo("Albums");
  await click("Scan Folder");
  await at("Albums");
  assert(
    !button("Back to File Types") &&
      !document.querySelector('[data-inspect-path="' + firstItem + '"]') &&
      document.activeElement?.getAttribute("data-type-item") !== firstItem &&
      scans().length === refreshCount + 1,
    "Back after refresh restored an expired File Types origin",
  );
  const reload = calls.filter((c) => c.cmd === "prepare_folder").slice(-1)[0];
  assert(reload.args.path === "/Fixture/Albums" && reload.args.reload === true,
    "Back did not explicitly reload the unavailable folder");

  // A folder named File Types must have a distinct accessible Back name.
  collisionFixture = true;
  await back("Fixture");
  await at("Fixture");
  await click("File Types");
  (await until(() => document.getElementById("file-type-txt"), "Missing collision category")).click();
  const collisionItem = "/Fixture/File Types/First.txt";
  (await typeButton(collisionItem)).click();
  await at("File Types");
  await open("/Fixture/File Types/Deep");
  await at("Deep");
  assert(
    !!document.querySelector('[aria-label="Back to folder File Types"]') &&
      !!button("Back to File Types") &&
      !document.querySelector('[aria-label="Back to File Types"]'),
    "Folder Back and File Types Back have ambiguous accessible names",
  );
  await backTo("File Types");
  await at("File Types");
  await click("Back to File Types");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === collisionItem,
    "Type return after collision lost focus",
  );

  // An unchanged child refresh must preserve the parent's independent visit.
  collisionFixture = false;
  paginationFixture = true;
  await rescan();
  await click("Next");
  await until(
    () => document.querySelector('[data-inspect-path="/Fixture/Albums"]'),
    "Parent page 2 missing before refresh",
  );
  await open("/Fixture/Albums");
  await at("Albums");
  await rescan();
  await until(() => !!button("File Types"), "Child refresh did not finish");
  await backTo("Fixture");
  await at("Fixture");
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === "/Fixture/Albums",
    "Unchanged child refresh lost parent focus",
  );
  assert(
    [...document.querySelectorAll(".pages")].some((el) => el.textContent?.includes("Page 2 of 2")),
    "Unchanged child refresh lost parent page",
  );

  // Refreshing a sibling must preserve an unaffected same-folder type origin.
  paginationFixture = false;
  await rescan();
  await until(
    () => document.querySelector('[data-inspect-path="/Fixture/Albums"]'),
    "Parent fixture did not reset",
  );
  await open("/Fixture/Albums");
  await at("Albums");
  await typePage();
  const sameFolderItem = nestedPaths[30];
  (await typeButton(sameFolderItem)).click();
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === sameFolderItem,
    "Same-folder item did not open",
  );
  await back("Fixture");
  await at("Fixture");
  await open("/Fixture/Exports");
  await at("Exports");
  await rescan();
  await until(() => !!button("File Types"), "Sibling refresh did not finish");
  await backTo("Fixture");
  await at("Fixture");
  await backTo("Albums");
  await at("Albums");
  await click("Back to File Types");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === sameFolderItem,
    "Sibling refresh lost the unaffected type origin",
  );
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2"),
    "Sibling refresh lost the type category or page",
  );

  // The pinned startup overview must not restore a type origin whose item was deleted.
  startupFixture = true;
  removedItem = false;
  await start();
  await control('.choice[aria-label="Scan Mac"]');
  await at("Storage overview");
  await click("File Types");
  (await until(() => document.getElementById("file-type-txt"), "Startup type category missing")).click();
  (await typeButton(firstItem)).click();
  await at("Albums");
  removeOnRefresh = true;
  await rescan();
  await until(() => removedItem, "Startup item was not removed");
  await until(() => !!button("File Types"), "Startup child refresh did not finish");
  await backTo("/");
  await at("Storage overview");
  await until(
    () => document.activeElement?.id === "result-heading",
    "Startup Back did not focus the overview heading",
  );
  assert(
    button("Folders")?.getAttribute("aria-pressed") === "true" &&
      !document.querySelector('[data-type-item="' + firstItem + '"]') &&
      !button("Back to File Types"),
    "Pinned startup Back restored a deleted File Types item",
  );

  // A changed listing must still restore an item whose identity remains valid.
  removedItem = false;
  startupExtra = false;
  startupManyTypes = true;
  await start();
  await control('.choice[aria-label="Scan Mac"]');
  await at("Storage overview");
  await click("File Types");
  (await until(() => document.getElementById("file-type-txt"), "Startup category missing")).click();
  await click("Next");
  (await typeButton(firstItem)).click();
  await at("Albums");
  changeListingOnRefresh = true;
  await rescan();
  await until(() => startupExtra, "Changed startup listing was not returned");
  await until(() => !!button("File Types"), "Startup refresh did not finish");
  await backTo("/");
  await at("Storage overview");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === firstItem,
    "Valid startup type item did not regain focus",
  );
  assert(
    document.getElementById("file-types-heading")?.textContent === "txt" &&
      document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2"),
    "Changed listing discarded a valid type category or page",
  );
  const activation = activations().slice(-1)[0];
  assert(activation.args.restoreTypeItem === firstItem,
    "Back did not request identity validation for the focused type item");

  // An inspected folder is not a focused File Types item.
  startupFixture = false;
  startupManyTypes = false;
  await start();
  await control('.choice[aria-label="Scan a Folder"]');
  await at("Fixture");
  await open("/Fixture/Albums");
  await at("Albums");
  (await until(
    () => document.querySelector<HTMLButtonElement>('[data-inspect-path="/Fixture/Albums/Deep"]'),
    "Missing inspected folder",
  )).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  await click("File Types");
  (await until(() => document.getElementById("file-type-txt"), "Missing category")).click();
  await back("Fixture");
  await at("Fixture");
  await backTo("Albums");
  await at("Albums");
  await until(() => document.getElementById("file-types-heading")?.textContent === "txt",
    "Back did not restore the type category");
  assert(activations().slice(-1)[0].args.restoreTypeItem == null,
    "An inspected folder was sent as a type focus item");

  // A transient validation error leaves the same-folder return available to retry.
  await click("Next");
  (await typeButton(nestedPaths[30])).click();
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === nestedPaths[30],
    "Local item did not open",
  );
  rejectFocusOnce = true;
  const validationsBefore = calls.filter((c) => c.cmd === "validate_type_item" && c.args.focusOnly).length;
  await click("Back to File Types");
  await until(() => calls.filter((c) => c.cmd === "validate_type_item" && c.args.focusOnly).length > validationsBefore,
    "Focus validation was not requested");
  await frame();
  assert(heading() === "Albums" && !!button("Back to File Types"),
    "Transient validation error discarded the return");
  await click("Back to File Types");
  await until(
    () => document.activeElement?.getAttribute("data-type-item") === nestedPaths[30],
    "Retry did not restore the valid type item",
  );
  assert(document.querySelector(".result-pages")?.textContent?.includes("Page 2 of 2"),
    "Retry lost the type page");

  // A definite identity mismatch clears the stale return.
  (await typeButton(nestedPaths[30])).click();
  await until(
    () => document.activeElement?.getAttribute("data-inspect-path") === nestedPaths[30],
    "Local item did not reopen",
  );
  invalidFocusOnce = true;
  await click("Back to File Types");
  await until(() => document.activeElement?.id === "result-heading",
    "Invalid type focus did not return to the folder heading");
  assert(!button("Back to File Types") && button("Folders")?.getAttribute("aria-pressed") === "true",
    "Identity mismatch retained the stale type return");
}
const output = document.querySelector("output")!;
const accessKey = "spaceglance.scanAccess.v1";
const oldAccess = localStorage.getItem(accessKey);
run()
  .then(() => {
    output.value = "PASS";
  })
  .catch((error) => {
    output.value = "FAIL " + error;
  })
  .finally(() => {
    if (oldAccess === null) localStorage.removeItem(accessKey);
    else localStorage.setItem(accessKey, oldAccess);
    output.hidden = false;
  });
