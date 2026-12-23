import { Notice } from "./AccountView";
import Icon from "./Icon";
import { LastScan } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import { size } from "./model";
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
  volume,
  access,
}: {
  history: HistoryStatus | null;
  onRestore: () => void;
  onScan: () => void;
  busy: boolean;
  onChoose: (source: Source, trigger: HTMLButtonElement) => void;
  resume?: string;
  onResume: () => void;
  volume?: VolumeStats | null;
  access: Access | null;
}) {
  const scope = access?.mode === "full"
      ? "Startup disk · Read-only, subject to macOS permissions"
      : access?.mode === "limited"
        ? "System and app folders only · Read-only"
        : access?.mode === "custom"
          ? `${access.folders.length} chosen folder${access.folders.length === 1 ? "" : "s"} · Read-only`
          : null;

  const used = volume && `${size(volume.used)} used of ${size(volume.total)}`;
  return (
    <section className="start" aria-labelledby="scan-title">
      <div className="home-details pane">
        <Notice/>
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
          {choices.map(({ id, name, icon, summary }) => (
            <button
              key={id}
              className={id === "mac" ? "choice primary" : "choice secondary"}
              disabled={busy}
              onClick={(event) => onChoose(id, event.currentTarget)}
              aria-describedby={id + "-summary"}
              aria-label={name}
              title={id === "mac" && scope ? scope : summary}
            >
              <Icon name={icon} size={19} />
              <strong>{name}</strong>
              <span className="sr-only" id={id + "-summary"}>
                {id === "mac" && scope ? scope : summary}
              </span>
            </button>
          ))}
        </div>
        <p className="home-note">
          Scanning won’t change or remove your files.
        </p>
        {resume && (
          <button className="home-resume" disabled={busy} onClick={onResume}>
            Return to {resume}
          </button>
        )}
      </div>
      {(history?.last || history?.invalid) && (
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
