import { mockIPC } from "@tauri-apps/api/mocks";
import type { Row } from "../src/model";

if ("__TAURI_INTERNALS__" in window) throw Error("Standalone browser only");
const storage = "spaceglance.scanAccess.v1";
const before = localStorage.getItem(storage);
const rows: Row[] = Array.from({length:215}, (_, i) => ({
  path: "/Sample/item" + i, name: "item" + i, bytes: 215 - i,
  category:"Folder", reason:"Test", browse:true, selectable:false, partial:0, sensitive:false,
}));
type Query = { page?:number; focus?:string; ascending?:boolean; others?:boolean };
function listing(request:Query) {
  const ordered = request.others ? rows.slice(6) : request.ascending ? [...rows].reverse() : rows;
  const index = ordered.findIndex(row => row.path === request.focus);
  const page = index < 0 ? request.page ?? 0 : Math.floor(index/100);
  return {rows: ordered.slice(page*100,page*100+100),
    paging: {page, count:ordered.length, total:23220, positive:215, leading:rows.slice(0,6), folders:true}};
}
let scans = 0;
mockIPC(async (cmd, payload) => {
  const { page, session } = payload as { page: Query; session:number };
  if (cmd === "scan_history") return { enabled: false };
  if (cmd === "startup_volume") return null;
  if (cmd === "run_scan") {
    scans++;
    return { session:1,root:"/",folder:"/Sample",app:null,library:null,links:0,skipped:0,
      omitted:[],note:"",...listing({}) };
  }
  if (cmd === "folder_page" && session === 1) return listing(page);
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
async function run() {
  localStorage.setItem(storage,JSON.stringify({mode:"limited"}));
  await import("../src/main");
  (await wait('.choice[aria-label="Scan Mac"]')).click();
  (await wait('.table-scroll .pages button:last-child')).click();
  await wait('[data-inspect-path="/Sample/item100"]');
  button(".sort")!.click();
  await wait('[aria-sort="ascending"]');
  await wait('[data-inspect-path="/Sample/item100"]');
  const compact = !button(".full-map .legend button")!.offsetWidth;
  if (compact) button(".map-toggle")!.click();
  const map = compact ? "dialog " : ".full-map ";
  const more = await wait(map + '.legend button[aria-expanded="false"]');
  more.click();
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
}
const output=document.querySelector("output")!;
run().then(()=>{output.value="PASS";},e=>{output.value="FAIL "+e;}).finally(()=>{
  if (before===null) localStorage.removeItem(storage); else localStorage.setItem(storage,before);
  output.hidden=false;
});
