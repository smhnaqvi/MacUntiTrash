import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Icon from "./Icon";
import { StartupVolume } from "./StorageBars";
import type { VolumeStats } from "./model";

export const sources = [
  { id: "start", name: "Start", icon: "house" },
  { id: "mac", name: "Scan Mac", icon: "drive" },
  { id: "folder", name: "Scan a Folder", icon: "folder" },
  { id: "app", name: "Review an App", icon: "app" },
] as const;
export type Source = (typeof sources)[number]["id"];

const choices = [
  { ...sources[1], summary: "Read-only overview of accessible locations on this Mac." },
  { ...sources[2], summary: "Compare folders and file types in a location you choose." },
  { ...sources[3], summary: "Inspect an app and check its Library data separately." },
];

export default function Start({
  busy,
  onChoose,
  resume,
  onResume,
  scanningMac,
}: {
  busy: boolean;
  onChoose: (source: Source, trigger: HTMLButtonElement) => void;
  resume?: string;
  onResume: () => void;
  scanningMac?: boolean;
}) {
  const [volume, setVolume] = useState<VolumeStats | null>(null);
  useEffect(() => {
    let current = true;
    void invoke<VolumeStats | null>("startup_volume").then((snapshot) => {
      if (current && snapshot && snapshot.total > 0) setVolume(snapshot);
    }).catch(() => { /* Capacity is optional. Scans remain available. */ });
    return () => { current = false; };
  }, []);

  return (
    <section className="start" aria-labelledby="scan-title">
      <header>
        <h1 id="scan-title" tabIndex={-1}>Storage</h1>
        {resume && <button disabled={busy} onClick={onResume}>Return to {resume}</button>}
      </header>
      <StartupVolume volume={volume} />
      <div className="choices">
        {choices.map(({ id, name, icon, summary }) => (
          <button key={id} className="choice" disabled={busy}
            onClick={(event) => onChoose(id, event.currentTarget)} aria-describedby={id + "-summary"}
            aria-label={name}>
            <Icon name={icon} size={22} />
            <span className="row-copy">
              <strong>{name}</strong>
              <small id={id + "-summary"}>{scanningMac && id === "mac" ? "Scanning your Mac. View progress." : summary}</small>
            </span>
            <Icon name="right" size={14} />
          </button>
        ))}
      </div>
      <small>Nothing moves to Trash without your confirmation.</small>
    </section>
  );
}
