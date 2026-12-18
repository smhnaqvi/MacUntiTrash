import type { VolumeStats } from "./model";
import { size } from "./model";

export function StartupVolume({
  volume,
  preparing = false,
}: {
  volume?: VolumeStats | null;
  preparing?: boolean;
}) {
  return (
    <div className="scan-volume">
      <dl aria-label="Startup volume">
        {(
          [
            ["total", "Startup capacity"],
            ["used", "Used"],
            ["available", "Available"],
          ] as const
        ).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>
              {volume ? size(volume[key]) : preparing ? "—" : "Unavailable"}
            </dd>
          </div>
        ))}
      </dl>
      <div
        className="storage-track"
        role={volume ? "meter" : undefined}
        aria-hidden={!volume || undefined}
        aria-label={volume ? "Startup volume used" : undefined}
        aria-valuemin={volume ? 0 : undefined}
        aria-valuemax={volume?.total}
        aria-valuenow={volume?.used}
        aria-valuetext={
          volume
            ? size(volume.used) + " used of " + size(volume.total)
            : undefined
        }
      >
        {volume && (
          <span style={{ width: (volume.used / volume.total) * 100 + "%" }} />
        )}
      </div>
    </div>
  );
}

export function LocationProgress({
  handled,
  total,
}: {
  handled: number;
  total?: number | null;
}) {
  const known = total != null;
  const amount = !known
    ? "Discovering…"
    : handled.toLocaleString("en-US") + " of " + total.toLocaleString("en-US");
  return (
    <div className="location-progress">
      <div className="location-count">
        <strong>Top-level locations handled</strong>
        <span>{amount}</span>
      </div>
      <div
        className={known ? "scan-track location-track" : "scan-track"}
        role="progressbar"
        aria-label="Top-level locations handled"
        aria-valuetext={amount}
        aria-valuemin={known ? 0 : undefined}
        aria-valuemax={total || undefined}
        aria-valuenow={total ? handled : undefined}
        aria-hidden={total === 0 || undefined}
      >
        {known && (
          <span
            style={{ width: (total ? (handled / total) * 100 : 0) + "%" }}
          />
        )}
      </div>
      <small>Includes skipped locations. Locations vary in size.</small>
    </div>
  );
}
