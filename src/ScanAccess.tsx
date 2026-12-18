import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Sheet from "./Sheet";

export type Access = { mode: "limited" | "custom" | "full"; folders: string[] };
const key = "spaceglance.scanAccess.v1";

export function readAccess(): Access | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved?.mode === "limited" || saved?.mode === "full")
      return { mode: saved.mode, folders: [] };
    if (saved?.mode === "custom" && Array.isArray(saved.folders) &&
      saved.folders.length && saved.folders.every((p: unknown) => typeof p === "string" && p.startsWith("/")))
      return { mode: "custom", folders: saved.folders };
  } catch { /* Ask again if storage is unavailable or malformed. */ }
  return null;
}

const modes = [
  ["limited", "Limited Access", "Only /Applications, /System/Applications, /System/Library and /usr."],
  ["custom", "Custom Access", "Choose folders on your startup disk."],
  ["full", "Full Disk Access", "Include personal folders that macOS lets SpaceGlance read."],
] as const;

export default function ScanAccess({ first, onClose, onSave, unavailable }: {
  unavailable: string[];
  first: boolean;
  onClose: () => void;
  onSave: (access: Access) => void;
}) {
  const add = useRef<HTMLButtonElement>(null);
  const [saved] = useState(readAccess);
  const [mode, setMode] = useState<Access["mode"]>(saved?.mode ?? "limited");
  const [folders, setFolders] = useState(saved?.folders ?? []);
  const [retry, setRetry] = useState(unavailable);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");

  async function configure() {
    setWaiting(true);
    setError("");
    try {
      if (mode === "full") await invoke("open_disk_access");
      else {
        const picked = await invoke<string[] | null>("choose_scan_folders");
        if (picked) {
          setFolders([...new Set([...folders, ...picked])]);
          setRetry(retry.filter(path => !picked.includes(path)));
        }
      }
    } catch (reason) { setError(String(reason)); }
    finally { setWaiting(false); }
  }
  function save() {
    const access = { mode, folders: mode === "custom" ? folders : [] };
    try { localStorage.setItem(key, JSON.stringify(access)); }
    catch { setError("Could not save your choice on this Mac. Try again."); return; }
    onSave(access);
  }

  return (
    <Sheet className="access-sheet" title={first ? "What should Scan Mac include?" : "Settings · Scan Mac"}
      closeLabel="Cancel" onClose={() => { if (!waiting) onClose(); }}
      action={<button className="primary" disabled={waiting || (mode === "custom" && !folders.length)}
        onClick={save}>{first ? "Save and Scan" : "Save"}</button>}>
      <fieldset className="access-options" disabled={waiting}>
        <legend className="sr-only">Scan Mac access</legend>
        {modes.map(([id, name, detail]) => (
          <label key={id}>
            <input type="radio" name="access" value={id} checked={mode === id}
              onChange={() => { setError(""); setMode(id); }} />
            <span><strong>{name}</strong><small>{detail}</small></span>
          </label>
        ))}
      </fieldset>
      {mode === "custom" && <>
        <button ref={add} className="configure-access" disabled={waiting} onClick={configure}>Add Folders…</button>
        <small role="status">{folders.length
          ? `${folders.length} folder${folders.length === 1 ? "" : "s"} selected`
          : "Add at least one folder to continue."}</small>
        {folders.map(path => <div key={path} className="access-path">
          <div><bdi>{path}</bdi>
            {retry.includes(path) && <small className="warning">Unavailable · Select again using Add Folders, or remove this path.</small>}
          </div>
          <button disabled={waiting} aria-label={"Remove " + path}
            onClick={() => {
              setFolders(folders.filter(p => p !== path));
              setRetry(retry.filter(p => p !== path));
              add.current?.focus();
            }}>Remove</button>
        </div>)}
        {!!retry.length && <small>Save, then run Scan Mac again to check access.</small>}
      </>}
      {mode === "full" && <>
        <button className="configure-access" disabled={waiting} onClick={configure}>Open System Settings…</button>
        <p>Enable this copy of SpaceGlance under Privacy &amp; Security → Full Disk Access, then reopen the app. Otherwise macOS may ask for access or skip files.</p>
      </>}
      {error && <p role="alert" className="warning">{error}</p>}
      <small className="scope-note">Saving changes the scan scope only. macOS controls permissions.{" "}
        {first ? "Edit this later in Settings." : "Changing scope clears Mac results after any running scan finishes."}
      </small>
    </Sheet>
  );
}
