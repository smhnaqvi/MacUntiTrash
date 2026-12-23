import { mockIPC } from "@tauri-apps/api/mocks";
import type { Row } from "../src/model";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
const storage = "spaceglance.scanAccess.v1";
const before = localStorage.getItem(storage);
const rows: Row[] = Array.from({length:215}, (_, i) => ({
  path: "/Sample/item" + i, name: "item" + i, bytes: 215 - i,
  category:"Folder", reason:"Test", browse:true, selectable:false, partial:0, sensitive:false,
}));
type Query = { page?:number; focus?:string; revealed?:string; ascending?:boolean; others?:boolean };
function listing(request:Query) {
  const revealed = rows.find(row => row.path === request.focus && row.bytes < 24)?.path ?? request.revealed;
  const ordered = request.others ? rows.slice(6)
    : rows.filter(row => row.bytes >= 24 || row.path === revealed);
  if (request.ascending && !request.others) ordered.reverse();
  const index = ordered.findIndex(row => row.path === request.focus);
  const page = index < 0 ? request.page ?? 0 : Math.floor(index/100);
  return {rows: ordered.slice(page*100,page*100+100),
    paging: {page, count:215, visibleCount:ordered.length, total:23220, positive:215, leading:rows.slice(0,6), folders:true}};
}
let scans = 0;
let releaseFolder: (() => void) | undefined;
mockIPC(async (cmd, payload) => {
  const { page, session, path } = payload as { page: Query; session:number; path:string };
  if (cmd === "scan_history") return { enabled: false };
  if (cmd === "startup_volume") return null;
  if (cmd === "run_scan") {
    scans++;
    if (scans > 1) {
      const amounts = scans === 2 ? [9981, 10, 9, 0] : scans === 3 ? Array(1001).fill(1) : [...Array(100).fill(1000), 1];
      const local = amounts.map((bytes, i) => ({
        ...rows[0], path: "/Local/item" + i, name: "item" + i, bytes,
        category: "File", browse: false, selectable: true, partial: bytes === 0 ? 1 : 0,
      }));
      if (scans === 4) Object.assign(local[0], {category:"Folder", browse:true, selectable:false});
      return { session:scans, root:"/Local", folder:"/Local", app:null, library:null, links:0,
        skipped:1, omitted:["/Local/missing"], note:"", rows:local };
    }
    return { session:1,root:"/",folder:"/Sample",app:null,library:null,links:0,skipped:0,
      fileTypes: [{ label: "txt", bytes: 12, count: 1, items: [{path: "/Sample/text.txt", bytes: 12}] }],
      omitted:[],note:"",...listing({}) };
  }
  if (cmd === "folder_page" && session === 1) return listing(page);
  if (cmd === "prepare_folder" && session === 4)
    return new Promise(resolve => { releaseFolder = () => resolve("ready"); });
  if (cmd === "stop_scan" && releaseFolder) { releaseFolder(); return; }
  if (cmd === "prepare_folder") return "ready";
  if (cmd === "activate_folder") {
    const base = {root:"/",folder:path,app:null,library:null,links:0,skipped:0,omitted:[],note:""};
    if (path === "/Sample/item214") return {...base,session:101,rows:[]};
    if (path === "/Sample") return {...base,session:102,...listing(page)};
  }
  if (cmd === "selection_bytes" && session === 2) return 9;
  if (cmd === "selection_bytes" && session === 3) return (payload as {paths:string[]}).paths.length;
  throw Error(cmd);
}, {shouldMockEvents:true});

const button = (selector:string) => document.querySelector<HTMLButtonElement>(selector);
async function wait(selector:string) {
  const end = performance.now()+4000;
  while (!button(selector)) {
    if (performance.now()>end) throw Error(selector);
    await new Promise(requestAnimationFrame);
  }
  return button(selector)!;
}
async function waitFocused(selector:string) {
  const end = performance.now()+4000;
  while (true) {
    const target = button(selector);
    if (target && document.activeElement === target) return;
    if (performance.now()>end) throw Error("Missing focus on " + selector);
    await new Promise(requestAnimationFrame);
  }
}
async function run() {
  localStorage.setItem(storage,JSON.stringify({mode:"limited"}));
  await import("../src/main");
  (await wait('.choice[aria-label="Scan Mac"]')).click();
  const first = await wait('[data-inspect-path="/Sample/item0"]');
  const fractions = () => [...document.querySelectorAll(".ring [stroke-dasharray]")]
    .map(arc => arc.getAttribute("stroke-dasharray")).join();
  const beforeFocus = fractions();
  first.focus();
  await wait(".ring .arc-marker");
  if (fractions() !== beforeFocus || first.title ||
      getComputedStyle(first.closest("tr")!.querySelector(".share-cell div")!).visibility !== "visible") {
    throw Error("Row focus changed the allocation or hid its share");
  }
  button('[data-inspect-path="/Sample/item7"]')!.focus();
  await new Promise(requestAnimationFrame);
  if (!button(".other-toggle")?.textContent?.includes("combined") ||
      !button(".allocation-note .share")?.textContent?.includes("item7")) {
    throw Error("Individual and grouped allocation are indistinguishable");
  }
  (await wait('.table-scroll .pages button:last-child')).click();
  await wait('[data-inspect-path="/Sample/item100"]');
  button(".sort")!.click();
  await wait('[aria-sort="ascending"]');
  await wait('[data-inspect-path="/Sample/item100"]');
  const table = document.querySelector<HTMLElement>(".table-scroll")!;
  table.scrollTop = 200;
  const top = table.scrollTop;
  button(".coverage-link")!.click();
  await wait("#coverage-heading");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await wait(".coverage-link");
  if (top <= 0 || table.scrollTop !== top || !button('[data-inspect-path="/Sample/item100"][aria-current]')) {
    throw Error("Coverage lost page, scroll or selection");
  }
  const arcs = () => [...document.querySelectorAll(".ring circle")].map(el => el.getAttribute("stroke-dasharray")).join();
  const allocation = arcs();
  button(".view-switch button:last-child")!.click();
  await wait("#file-type-txt");
  for (const detail of [false, true]) {
    if (detail) {
      button("#file-type-txt")!.click();
      await wait(".type-file");
    }
    button(".coverage-link")!.click();
    await wait("#coverage-heading");
    if (!allocation || arcs() !== allocation || !button("figcaption")?.textContent?.includes("Measured storage")) {
      throw Error("Coverage did not show the folder allocation");
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wait(".coverage-link");
    if (!button(detail ? ".type-file" : "#file-type-txt")) throw Error("Coverage lost the type selection");
  }
  button(".view-switch button:first-child")!.click();
  const more = await wait(".other-toggle");
  if (!more.textContent?.includes("Other Items (209)")) throw Error("Incorrect group count");
  more.click();
  const map = "dialog ";
  await wait(map + ".map-row");
  button(map + ".other-items .pages button:last-child")!.click();
  await wait(map + '.other-items .pages button:first-child:enabled');
  const end = performance.now()+4000;
  while (!button(map + ".map-row")?.textContent?.startsWith("item106 ")) {
    if (performance.now()>end) throw Error("Other page");
    await new Promise(requestAnimationFrame);
  }
  button(map + ".map-row")!.click();
  await wait('[data-inspect-path="/Sample/item106"][aria-current]');
  if (scans !== 1 || document.querySelectorAll("tbody tr").length !== 100) throw Error("page size or rescan");
  if (button('[data-inspect-path="/Sample/item214"]') || !button(".status-bar")?.textContent?.includes("215 items")) {
    throw Error("Ascending page leaked a tiny row or lost the full count");
  }
  more.click();
  for (const i of [6, 106, 206]) {
    await wait('dialog .map-row bdi[title="/Sample/item' + i + '"]');
    if (i !== 206) button("dialog .pages button:last-child")!.click();
  }
  const last = button("dialog .map-row:last-child")!;
  last.focus();
  last.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowUp", bubbles:true}));
  if (document.activeElement !== last.previousElementSibling) throw Error("Group keyboard navigation");
  last.click();
  const revealed = await wait('[data-inspect-path="/Sample/item214"][aria-current]');
  if (document.activeElement !== revealed || scans !== 1) throw Error("Grouped remote item not focused");
  button(".table-scroll .pages button:last-child")!.click();
  await wait('[data-inspect-path="/Sample/item92"][aria-current]');
  button(".table-scroll .pages button:first-child")!.click();
  const opener = await wait('[data-inspect-path="/Sample/item214"][aria-current]');
  button('[data-inspect-path="/Sample/item191"]')!.dispatchEvent(new MouseEvent("click", {bubbles:true,detail:1}));
  await wait('[data-inspect-path="/Sample/item191"][aria-current]');
  opener.closest("tr")!.querySelector<HTMLButtonElement>(".row-enter")!.click();
  (await wait('.back[aria-label="Back to folder Sample"]')).click();
  await waitFocused('[data-inspect-path="/Sample/item214"]');
  if (!button('[data-inspect-path="/Sample/item191"][aria-current]')) throw Error("Back lost independent inspection");

  async function localScan() {
    (await wait('[data-source="start"]')).click();
    (await wait('.choice[aria-label="Scan a Folder"]')).click();
    return wait(".other-toggle");
  }
  const single = await localScan();
  if (!single.textContent?.includes("Other Items (1) · 9 B") ||
      !button('[data-inspect-path="/Local/item1"]') || button('[data-inspect-path="/Local/item2"]') ||
      !button('[data-inspect-path="/Local/item3"]') || !button('tbody span[title="/Local/missing"]')) {
    throw Error("Strict threshold, unavailable or omitted rows");
  }
  for (let i = 0; i < 2; i++) {
    button(".sort")!.focus();
    button(".ring [stroke-dasharray]")!.dispatchEvent(new MouseEvent("click", {bubbles:true}));
    await waitFocused('[data-inspect-path="/Local/item0"]');
  }
  const nextRow = button('[data-inspect-path="/Local/item1"]')!;
  nextRow.focus();
  nextRow.dispatchEvent(new MouseEvent("click", {bubbles:true,detail:1}));
  await wait('[data-inspect-path="/Local/item1"][aria-current]');
  if (document.activeElement !== nextRow) throw Error("Stale chart focus");
  single.click();
  (await wait("dialog .map-row")).click();
  const tiny = await wait('[data-inspect-path="/Local/item2"][aria-current]');
  if (document.activeElement !== tiny) throw Error("Local item not focused");
  tiny.closest("tr")!.querySelector("input")!.click();
  await wait("input:checked");
  button('[data-inspect-path="/Local/item1"]')!.dispatchEvent(new MouseEvent("click", {bubbles:true,detail:1}));
  await wait('[data-inspect-path="/Local/item1"][aria-current]');
  if (!button("input:checked") || !tiny.isConnected) throw Error("Checked small row disappeared");
  const all = await localScan();
  if (!all.textContent?.includes("Other Items (1,001)") || button("tbody .row-target") ||
    fractions() !== "100 0") throw Error("All-small group did not represent the whole allocation");
  all.click();
  (await wait("dialog .map-row")).click();
  const firstTiny = await wait('[data-inspect-path="/Local/item0"]');
  const check = firstTiny.closest("tr")!.querySelector("input")!;
  check.click();
  await wait("input:checked");
  all.click();
  (await wait('dialog bdi[title="/Local/item1"]')).click();
  await waitFocused('[data-inspect-path="/Local/item1"]');
  firstTiny.dispatchEvent(new MouseEvent("click", {bubbles:true,detail:1}));
  await wait('[data-inspect-path="/Local/item0"][aria-current]');
  check.focus();
  check.click();
  await waitFocused('input[aria-label="Check /Local/item0"]:not(:checked)');
  if (!button('[data-inspect-path="/Local/item1"]')) throw Error("Unchecking hid a revealed row");
  const paged = await localScan();
  button(".sort")!.click();
  await wait('[aria-sort="ascending"]');
  button(".row-enter")!.click();
  await wait(".row-finder:disabled");
  paged.click();
  (await wait('dialog bdi[title="/Local/item100"]')).click();
  await waitFocused('[data-inspect-path="/Local/item100"]');
  button(".table-scroll .pages button:last-child")!.click();
  await waitFocused('[data-inspect-path="/Local/item99"][aria-current]');
  document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}));
  await wait(".row-finder:enabled");
  button(".sort")!.click();
  await wait('[aria-sort="descending"]');
  (await wait(".table-scroll .pages button:last-child:enabled")).click();
  await waitFocused('[data-inspect-path="/Local/item100"][aria-current]');
}
const output=document.querySelector("output")!;
run().then(()=>{output.value="PASS";},e=>{output.value="FAIL "+e;}).finally(()=>{
  if (before===null) localStorage.removeItem(storage); else localStorage.setItem(storage,before);
  output.hidden=false;
});
