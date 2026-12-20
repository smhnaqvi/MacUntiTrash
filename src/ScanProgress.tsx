import StorageSphere from "./StorageSphere";
import { useEffect, useRef, useState } from "react";
import { elapsedTime, size } from "./model";
import type { VolumeStats } from "./model";
import { StartupVolume, LocationProgress } from "./StorageBars";
import type { Source } from "./Start";

export interface ProgressEvent {
  request: string;
  path: string;
  examined: number;
  skipped: number;
  allocated?: number;
  handled?: number;
  locations?: number | null;
}

interface Props {
  source: Source;
  startup: boolean;
  hidden: boolean;
  active: boolean;
  stopping: boolean;
  volume: VolumeStats | null;
  progress: ProgressEvent | null;
  onStop: () => void;
}

export default function ScanProgress({
  source,
  startup,
  hidden,
  active,
  stopping,
  volume,
  progress,
  onStop,
}: Props) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [hidden]);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = performance.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [active]);
  if (hidden) return null;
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
  const split = path ? path.lastIndexOf("/") : -1;
  // Rechecking a file can finish without emitting any traversal samples.
  const metric = (value?: number) =>
    value == null && !startup ? "—" : (value ?? 0).toLocaleString("en-US");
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
      <StorageSphere
        ambient
        free={
          startup && volume && volume.total > 0
            ? volume.available / volume.total
            : undefined
        }
        scanning={!stopping}
      />
      <div className="scan-details">
        <header>
          <h1 id="progress-heading" tabIndex={-1} ref={title}>
            <span role="status">{heading}</span>
          </h1>
          <p>
            {startup
              ? "Startup disk · Read-only"
              : source === "app"
                ? "Checking application data"
                : "Checking accessible locations"}
          </p>
        </header>
        {startup && <StartupVolume volume={volume} preparing={!active} />}
        {source !== "app" && (
          <div>
            <p>Current folder</p>
            <div className="scan-area" dir="ltr" title={path}>
              {path && split > 0 && split < path.length - 1 ? (
                <>
                  <span>{path.slice(0, split)}</span>
                  <bdi>{path.slice(split)}</bdi>
                </>
              ) : (
                <span>{path || "Waiting for a location…"}</span>
              )}
            </div>
          </div>
        )}
        {startup ? (
          <LocationProgress
            handled={progress?.handled ?? 0}
            total={progress?.locations}
          />
        ) : (
          <div
            className="scan-track"
            role="progressbar"
            aria-label="Scan in progress"
          />
        )}
        <dl
          className={startup ? "scan-metrics" : "scan-metrics local-metrics"}
          aria-label="Scan activity"
        >
          {source !== "app" && (
            <>
              <div>
                <dt>Entries examined</dt>
                <dd>{metric(progress?.examined)}</dd>
              </div>
              {startup && (
                <div>
                  <dt>Allocated in files</dt>
                  <dd>
                    {progress?.allocated != null
                      ? size(progress.allocated)
                      : "—"}
                  </dd>
                </div>
              )}
              <div>
                <dt>Skipped</dt>
                <dd>{metric(progress?.skipped)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Elapsed</dt>
            <dd>{elapsedTime(seconds)}</dd>
          </div>
        </dl>
        <div className="scan-actions">
          <small>
            Time remaining is unknown while scanning.
            {startup && (
              <>
                <br />
                Hard links count once. APFS clones can share blocks.
              </>
            )}
          </small>
          <button onClick={onStop} disabled={!active || stopping}>
            {stopping ? "Canceling…" : "Cancel"}
          </button>
        </div>
      </div>
    </section>
  );
}
