import { AccountSettings, ConfirmDeletion, ReleaseAlerts } from "./AccountView";
import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { scanDate } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import { size } from "./model";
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
  ["full", "Startup Disk", "Scan the disk in read-only mode. Some protected items may be skipped."],
] as const;

export default function ScanAccess({ locked, scope, first, onClose, onSave, unavailable, history, updateHistory }: {
  locked: boolean;
  scope: string;
  history: HistoryStatus | null;
  updateHistory: (access: Access, enabled: boolean | undefined, clear: boolean) => Promise<void>;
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
  const [remember, setRemember] = useState<boolean>();
  const [remove, setRemove] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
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
  const access = { mode, folders: mode === "custom" ? folders : [] };
  const changed = JSON.stringify(access) !== JSON.stringify(saved);
  const clear = Boolean(history?.last || history?.invalid) && (remove || remember === false || changed);
  async function save() {
    if (clear && !confirmClear) { setConfirmClear(true); return; }
    if (clear || remember !== undefined || (changed && history?.enabled)) {
      setWaiting(true);
      try { await updateHistory(access, remember, clear || changed); }
      catch (reason) { setError(String(reason)); setWaiting(false); return; }
      setWaiting(false);
    }
    try { localStorage.setItem(key, JSON.stringify(access)); }
    catch { setError("Could not save your choice on this Mac. Try again."); return; }
    onSave(access);
  }

  if (deleting) return <ConfirmDeletion cancel={() => {
    setDeleting(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".delete-account")?.focus());
  }}/>;
  if (locked) return (
    <Sheet title="Settings" closeLabel="Done" onClose={onClose}>
      <p>{scope} · Read-only</p>
      <p>Scan access and history are locked until the current operation finishes.</p>
      <AccountSettings disabled={false}/>
    </Sheet>
  );
  if (confirmClear && clear) return (
    <Sheet key="confirm" title="Delete saved scan?" closeLabel="Cancel"
      onClose={() => { if (!waiting) setConfirmClear(false); }}
      action={<button className="danger" disabled={waiting} onClick={save}>Delete and Save</button>}>
      <p>Saving these settings removes the saved list of files and sizes. Your original files stay in place.</p>
      {!first && <ReleaseAlerts disabled={waiting}/>}
      {error && <p role="alert" className="warning">{error}</p>}
    </Sheet>
  );
  return (
    <Sheet className="access-sheet" title={first ? "What should Scan Mac include?" : "Settings"}
      closeLabel="Cancel" onClose={() => { if (!waiting) onClose(); }}
      action={<button className="primary" disabled={waiting || (mode === "custom" && !folders.length)}
        onClick={save}>{first ? "Save and Scan" : "Save"}</button>}>
      {!first && <AccountSettings onDelete={() => setDeleting(true)} disabled={waiting}/>}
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
        <button className="configure-access" disabled={waiting} onClick={configure}>Full Disk Access Settings…</button>
        <p>When prompted, choose the startup disk and click Allow. SpaceGlance remembers access on this Mac. Protected folders may also need Full Disk Access.</p>
      </>}
      {!first && <fieldset disabled={waiting} className="history-settings">
        <legend>Scan History</legend>
        {history ? <>
          <label><input type="checkbox" checked={remember ?? history.enabled ?? false}
            onChange={e => setRemember(e.target.checked)} /> Remember last Mac scan</label>
          <small>Keep names, paths and sizes on this Mac for read-only browsing.</small>
          {history.last && <small>{scanDate(history.last.stamp)} · {size(history.last.storage)} on disk</small>}
          {history.invalid && <small className="warning">Saved scan unavailable.</small>}
          {(history.last || history.invalid) && <button type="button" onClick={() => setRemove(!remove)}>
            {remove ? "Undo Deletion" : "Delete Saved Scan…"}</button>}
          {clear && <small className="warning">Saving will delete the previous scan.</small>}
        </> : <small>Scan history unavailable.</small>}
      </fieldset>}
      {!first && <ReleaseAlerts disabled={waiting}/>}
      {error && <p role="alert" className="warning">{error}</p>}
      <small className="scope-note">macOS controls permissions.{" "}
        {first ? "Edit this later in Settings." : "Changing scope clears current Mac results."}
      </small>
    </Sheet>
  );
}
