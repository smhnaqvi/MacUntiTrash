import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LastScan } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import StorageSphere from "./StorageSphere";
import { size } from "./model";
import type { Access } from "./ScanAccess";
import type { VolumeStats } from "./model";

type StartupVolume = VolumeStats & { name?: string };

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
  {
    ...sources[3],
    summary: "Review the app and optionally check its Library data.",
  },
];

export default function Start({
  busy,
  onChoose,
  resume,
  onResume,
  history,
  onRestore,
  onScan,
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
  const [volume, setVolume] = useState<StartupVolume | null>();
  useEffect(() => {
    let current = true;
    void invoke<StartupVolume | null>("startup_volume")
      .then((snapshot) => {
        if (current)
          setVolume(snapshot && snapshot.total > 0 ? snapshot : null);
      })
      .catch(() => {
        if (current) setVolume(null);
      });
    return () => {
      current = false;
    };
  }, []);

  const scope = scanningMac
    ? "Scanning your Mac · View progress"
    : access?.mode === "full"
      ? "Startup disk · Read-only, subject to macOS permissions"
      : access?.mode === "limited"
        ? "System and app folders only · Read-only"
        : access?.mode === "custom"
          ? `${access.folders.length} chosen folder${access.folders.length === 1 ? "" : "s"} · Read-only`
          : null;

  const free = volume
    ? Math.min(1, Math.max(0, volume.available / volume.total))
    : undefined;
  const used = volume && `${size(volume.used)} used of ${size(volume.total)}`;
  return (
    <section className="start" aria-labelledby="scan-title">
      <div className="home-content">
        <StorageSphere
          free={free}
          scanning={!!scanningMac}
          calm={!scanningMac}
          open={!busy && !scanningMac && history?.last ? onRestore : undefined}
        />
        <div className="home-details">
          <p className="home-kicker">STARTUP DISK</p>
          <h1 id="scan-title" tabIndex={-1} dir="auto" title={volume?.name}>
            {volume?.name || "Mac Storage"}
          </h1>
          <p className="home-available">
            {volume
              ? size(volume.available) + " available"
              : volume === null
                ? "Capacity unavailable"
                : "Reading capacity…"}
          </p>
          {volume && (
            <>
              <p className="home-used">{used}</p>
              <div
                className="home-capacity"
                role="meter"
                aria-label="Startup volume used"
                aria-valuemin={0}
                aria-valuemax={volume.total}
                aria-valuenow={volume.used}
                aria-valuetext={used || undefined}
              >
                <span
                  style={{ width: (100 * volume.used) / volume.total + "%" }}
                />
              </div>
            </>
          )}
          <div className="home-actions">
            {choices.map(({ id, name, summary }) => (
              <button
                key={id}
                className="choice"
                disabled={busy}
                onClick={(event) => onChoose(id, event.currentTarget)}
                aria-describedby={id + "-summary"}
                aria-label={name}
                title={id === "mac" && scope ? scope : summary}
              >
                <strong>{name}</strong>
                <span className="sr-only" id={id + "-summary"}>
                  {id === "mac" && scope ? scope : summary}
                </span>
              </button>
            ))}
          </div>
          <p className="home-note">
            {scanningMac
              ? scope
              : "Scanning won’t change or remove your files."}
          </p>
          {scope && !scanningMac && <small>{scope}</small>}
          {resume && (
            <button className="home-resume" disabled={busy} onClick={onResume}>
              Return to {resume}
            </button>
          )}
        </div>
      </div>
      {!scanningMac && (history?.last || history?.invalid) && (
        <LastScan
          status={history}
          busy={busy}
          onRestore={onRestore}
          onScan={onScan}
        />
      )}
    </section>
  );
}
