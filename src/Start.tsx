import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LastScan } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import Icon from "./Icon";
import { StartupVolume } from "./StorageBars";
import type { Access } from "./ScanAccess";
import type { VolumeStats } from "./model";

export const sources = [
  { id: "start", name: "Start", icon: "house" },
  { id: "mac", name: "Scan Mac", icon: "drive" },
  { id: "folder", name: "Scan a Folder", icon: "folder" },
  { id: "app", name: "Review an App", icon: "app" },
] as const;
export type Source = (typeof sources)[number]["id"];

const choices = [
  { ...sources[1], summary: "Choose which locations to scan. Read-only." },
  { ...sources[2], summary: "Compare sizes and review files in one folder." },
  { ...sources[3], summary: "Review the app and optionally check its Library data." },
];

export default function Start({
  busy,
  onChoose,
  resume,
  onResume,
  history, onRestore, onScan,
  scanningMac,
  access,
}: {
  history: HistoryStatus | null;
  onRestore: () => void;
  onScan: () => void;
  busy: boolean;
  onChoose: (source: Source, trigger: HTMLButtonElement) => void;
  resume?: string;
  onResume: () => void;
  scanningMac?: boolean;
  access: Access | null;
}) {
  const [volume, setVolume] = useState<VolumeStats | null>(null);
  useEffect(() => {
    let current = true;
    void invoke<VolumeStats | null>("startup_volume").then((snapshot) => {
      if (current && snapshot && snapshot.total > 0) setVolume(snapshot);
    }).catch(() => { /* Capacity is optional. Scans remain available. */ });
    return () => { current = false; };
  }, []);

  const scope = scanningMac ? "Scanning your Mac · View progress"
    : access?.mode === "full" ? "Startup disk · Read-only, subject to macOS permissions"
    : access?.mode === "limited" ? "System and app folders only · Read-only"
    : access?.mode === "custom" ? `${access.folders.length} chosen folder${access.folders.length === 1 ? "" : "s"} · Read-only`
    : null;

  return (
    <section className="start" aria-labelledby="scan-title">
      <header>
        <h1 id="scan-title" tabIndex={-1}>Mac Storage</h1>
        {resume && <button disabled={busy} onClick={onResume}>Return to {resume}</button>}
      </header>
      <StartupVolume volume={volume} />
      {!scanningMac && (history?.last || history?.invalid) &&
        <LastScan status={history} busy={busy} onRestore={onRestore} onScan={onScan} />}
      <div className="choices">
        {choices.map(({ id, name, icon, summary }) => (
          <button key={id} className="choice" data-scanning={id === "mac" && scanningMac ? true : undefined} disabled={busy}
            onClick={(event) => onChoose(id, event.currentTarget)} aria-describedby={id + "-summary"}
            aria-label={name}>
            <Icon name={icon} size={22} />
            <span className="row-copy">
              <strong>{name}</strong>
              <small id={id + "-summary"}>{id === "mac" && scope ? scope : summary}</small>
            </span>
            <Icon name="right" size={14} />
          </button>
        ))}
      </div>
      <small>Nothing moves to Trash without your confirmation.</small>
    </section>
  );
}
