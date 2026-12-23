import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { elapsedTime, singleLinePath, size } from "./model";
import type { Source } from "./Start";
import Sheet from "./Sheet";
import Ring from "./Ring";
import ScanFolder from "./ScanFolder";
import type { ScanGroup } from "./ScanFolder";

export interface ProgressEvent {
  request: string;
  path: string;
  examined: number;
  skipped: number;
  allocated?: number;
  group?: ScanGroup | null;
  handled?: number;
  locations?: number | null;
}

// A scan may emit its first sample before this pane mounts.
export function progressStore() {
  let sample: ProgressEvent | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => sample,
    update(next: ProgressEvent | null) {
      sample = next;
      listeners.forEach(notify => notify());
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

interface Props {
  source: Source;
  scope: string;
  startup: boolean;
  active: boolean;
  stopping: boolean;
  free?: number;
  samples: ReturnType<typeof progressStore>;
  onStop: () => void;
}

export default function ScanProgress({
  source, scope, startup, active, stopping, free, samples, onStop,
}: Props) {
  const title = useRef<HTMLHeadingElement>(null);
  const [panel, setPanel] = useState<"cancel" | "details" | null>(null);
  const progress = useSyncExternalStore(samples.subscribe, samples.read);
  useLayoutEffect(() => {
    if (!document.querySelector("dialog[open]")) title.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.repeat && !event.defaultPrevented &&
          !stopping && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setPanel("cancel");
      }
    }
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [stopping]);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const tick = () => setSeconds(Math.floor((performance.now() - start) / 1000));
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const heading = stopping ? "Cancelling…" : !active ? "Preparing scan…"
    : startup ? "Scanning…" : source === "app" ? "Reviewing app…" : "Scanning folder…";
  // Only walks rooted at / emit file allocations. The native counter
  // stays at its initial zero for independent folder scans.
  const measured = source === "mac" ? progress?.allocated : undefined;
  const path = progress?.path;
  const sampleGroup = progress?.group;
  const group = active && source !== "app"
    && typeof sampleGroup?.path === "string" && sampleGroup.path.startsWith("/") && /[^/]/.test(sampleGroup.path)
    && Number.isInteger(sampleGroup.allocated) && sampleGroup.allocated >= 0 ? sampleGroup : null;
  const split = path ? path.lastIndexOf("/") : -1;
  const handled = progress?.handled;
  const total = progress?.locations;
  const locations = handled != null && total != null && total > 0 && handled >= 0 && handled <= total
    ? { handled, total } : null;
  return (
    <section className="active-scan" aria-labelledby="progress-heading">
      <Ring progress={locations}
        sectors={[{ key: "progress", fraction: locations ? locations.handled / locations.total : .15, color: "var(--d0)" }]}
        caption={<>
          <strong>{locations ? `${locations.handled} of ${locations.total} locations handled` : "Time remaining unknown"}</strong>
          {startup && (free === undefined ? "Disk capacity unavailable" :
            <>Sphere　·　{Number((free * 100).toFixed(1))}% disk space available</>)}
        </>}>
        <ScanFolder group={group} stopping={stopping} clearGlass={free !== undefined && free >= 0.86} />
      </Ring>
      <div className="scan-details pane">
        <p className="kicker"><bdi title={scope}>{scope}</bdi>　 /　 {elapsedTime(seconds)} elapsed</p>
        <h1 id="progress-heading" tabIndex={-1} ref={title}>
          <span role="status">{heading}</span>
        </h1>
        {source !== "app" && <>
          <button className="scan-area" onClick={() => setPanel("details")}
            dir="ltr" title={path} aria-label={path ? "Current folder " + path : "Show scan details"}>
            {path && split > 0 && split < path.length - 1 ? (
              <>
                <span>{singleLinePath(path.slice(0, split))}</span>
                <bdi dir="ltr">{singleLinePath(path.slice(split))}</bdi>
              </>
            ) : (
              <span>{path ? singleLinePath(path) : "Waiting for a location…"}</span>
            )}
          </button>
          <dl className="scan-metrics" aria-label="Scan activity">
            <div><dt>Measured</dt><dd>{measured != null ? size(measured) : "—"}</dd></div>
            <div><dt>Entries examined</dt><dd>{progress?.examined?.toLocaleString("en-US") ?? "—"}</dd></div>
            <div><dt>Skipped entries</dt><dd>{progress?.skipped?.toLocaleString("en-US") ?? "—"}</dd></div>
          </dl>
        </>}
        <div className="scan-actions">
          <button className="secondary" onClick={() => setPanel("cancel")} disabled={stopping} aria-busy={stopping}>
            {stopping ? "Cancelling…" : "Cancel Scan"}
          </button>
          <button className="primary details-action" onClick={() => setPanel("details")}>Show Details</button>
        </div>
      </div>
      <footer className="status-bar">Read-only scan　·　Your files won’t change</footer>
      {panel === "cancel" && (
        <Sheet title="Cancel this scan?" closeLabel="Keep Scanning" primaryClose onClose={() => setPanel(null)}
          action={<button className="secondary" onClick={() => { setPanel(null); onStop(); }}>Cancel Scan</button>}>
          <p>The current scan will stop. Your files won’t change.</p>
        </Sheet>
      )}
      {panel === "details" && (
        <Sheet title="Scan details" closeLabel="Done" onClose={() => setPanel(null)}>
          {startup && <p>Top-level locations vary in size. The ring counts handled locations, including skips. It doesn’t estimate time remaining.</p>}
          <p>Hard links count once. APFS clones can share storage.</p>
          {path && <bdi dir="ltr">{path}</bdi>}
          {group && !stopping && <dl className="coverage-counts scan-group-details">
            <div><dt>Measured so far</dt><dd>{size(group.allocated)}</dd></div>
            <div><dt>Folder</dt><dd><bdi dir="ltr">{group.path}</bdi></dd></div>
          </dl>}
        </Sheet>
      )}
    </section>
  );
}
