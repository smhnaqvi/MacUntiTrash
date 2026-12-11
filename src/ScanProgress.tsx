import { useEffect, useRef, useState } from "react";
import { elapsedTime, size } from "./model";
import type { VolumeStats } from "./model";
import type { Source } from "./Start";

export interface ProgressEvent {
  request: string;
  path: string;
  examined: number;
  skipped: number;
}

interface Props {
  source: Source;
  startup: boolean;
  active: boolean;
  stopping: boolean;
  volume: VolumeStats | null;
  progress: ProgressEvent | null;
  onStop: () => void;
}

export default function ScanProgress({
  source,
  startup,
  active,
  stopping,
  volume,
  progress,
  onStop,
}: Props) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active || !startup) return;
    const start = performance.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [active, startup]);
  const heading = stopping
    ? "Canceling scan…"
    : !active
      ? "Preparing scan…"
      : startup
        ? "Scanning Mac…"
        : source === "app"
          ? "Reviewing app…"
          : "Scanning folder…";
  const path = progress?.path;
  return (
    <section
      className="scan-screen active-scan"
      aria-labelledby="progress-heading"
      onKeyDown={(event) => {
        if (event.key === "Escape" && active && !stopping) {
          event.preventDefault();
          onStop();
        }
      }}
    >
      <header>
        <h1 id="progress-heading" tabIndex={-1} ref={title}>
          <span role="status">{heading}</span>
        </h1>
        <p>
          {startup
            ? "Startup disk · Read-only"
            : "Checking accessible locations"}
        </p>
      </header>
      {startup && (
        <dl className="scan-volume" aria-label="Startup volume">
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
                {volume ? size(volume[key]) : active ? "Unavailable" : "—"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div>
        <p>Current folder</p>
        <div className="scan-area" dir="auto" title={path}>
          {path || "Waiting for a location…"}
        </div>
      </div>
      <div
        className="scan-track"
        role="progressbar"
        aria-label="Scan in progress"
      />
      {startup && (
        <dl className="scan-metrics" aria-label="Scan activity">
          <div>
            <dt>Entries examined</dt>
            <dd>{(progress?.examined ?? 0).toLocaleString("en-US")}</dd>
          </div>
          <div>
            <dt>Skipped</dt>
            <dd>{(progress?.skipped ?? 0).toLocaleString("en-US")}</dd>
          </div>
          <div>
            <dt>Elapsed</dt>
            <dd>{elapsedTime(seconds)}</dd>
          </div>
        </dl>
      )}
      <div className="scan-actions">
        <small>Time remaining is unknown during discovery.</small>
        <button onClick={onStop} disabled={!active || stopping}>
          Cancel
        </button>
      </div>
    </section>
  );
}
