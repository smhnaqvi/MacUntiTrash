import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Access } from "./ScanAccess";
import { size } from "./model";

export interface HistoryStatus {
  enabled: boolean | null;
  invalid?: boolean;
  last?: { stamp: number; allocated: number; examined: number; skipped: number; storage: number };
}

export function scanHistory(scope: Access | null, enabled?: boolean, clear = false) {
  return invoke<HistoryStatus>("scan_history", {
    access: scope?.mode, folders: scope?.folders ?? [], enabled, clear,
  });
}

export function scanDate(stamp: number) {
  return new Date(stamp).toLocaleString("en-US", {dateStyle: "medium", timeStyle: "short"});
}

export function LastScan({ status, busy, onRestore, onScan }: {
  status: HistoryStatus;
  busy: boolean;
  onRestore: () => void;
  onScan: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const last = status.last;
  const minutes = last && Math.max(0, Math.floor((now - last.stamp) / 60000));
  const ago = !minutes ? "Just now" : new Intl.RelativeTimeFormat("en").format(
    -Math.floor(minutes / (minutes < 60 ? 1 : minutes < 1440 ? 60 : 1440)),
    minutes < 60 ? "minute" : minutes < 1440 ? "hour" : "day",
  );
  return <section className="last-scan status-bar" aria-label="Last Mac Scan">
    <div className="row-copy">
      {last ? <>
        <span title={ago}>Last saved scan　·　{scanDate(last.stamp)}</span>
        <span className="sr-only">{size(last.allocated)} measured · {last.examined.toLocaleString("en-US")} entries</span>
        {last.skipped > 0 && <small className="warning">Partial scan · {last.skipped.toLocaleString("en-US")} skipped</small>}
      </> : <small className="warning">Saved scan unavailable. Scan again to update it.</small>}
    </div>
    <div className="last-actions">
      {last && <button className="tertiary" disabled={busy} onClick={onRestore}>View Last Scan <span aria-hidden="true">›</span></button>}
      {!last && <button disabled={busy} onClick={onScan}>Scan Again</button>}
    </div>
  </section>;
}
