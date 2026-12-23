import { useLayoutEffect, useRef, useState } from "react";
import { elapsedTime, size } from "./model";
import type { View } from "./model";
import { scanDate } from "./ScanHistory";

export default function Coverage({ view, name, allocation, count, skipped, stamp, onSettings }: {
  view: View;
  name: string;
  allocation: number;
  count: number;
  skipped: number | null;
  stamp?: number;
  onSettings: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [details, setDetails] = useState(false);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const summary = view.folder === "/" ? view.scanSummary : undefined;
  const amount = summary?.allocated == null && view.folder === "/" ? "listed allocation" : "measured";
  return (
    <>
      <section className="pane coverage-pane" aria-labelledby="coverage-heading">
        <p className="kicker"><bdi title={view.folder}>{name}</bdi>　 /　 Scan coverage</p>
        <h1 id="coverage-heading" ref={heading} tabIndex={-1}>
          {skipped === null ? "Coverage unavailable" : skipped ? "Partial scan" : "No entries skipped"}
        </h1>
        <p>{size(allocation)} {amount}　·　{summary?.examined != null
          ? summary.examined.toLocaleString("en-US") + " entries examined"
          : count.toLocaleString("en-US") + (count === 1 ? " listed item" : " listed items")}</p>
        {skipped === null ? <p>Skip counts are unavailable for this scan.</p> : skipped > 0 && <>
          <h2>{skipped.toLocaleString("en-US")} {skipped === 1 ? "entry" : "entries"} skipped</h2>
          <p>The measured size excludes skipped entries. Some items may use additional space.</p>
          <dl className="scan-metrics">
            <div><dt>Inaccessible, unsupported or out of scope</dt><dd>{view.skipped.toLocaleString("en-US")}</dd></div>
            <div><dt>Symbolic links skipped</dt><dd>{view.links.toLocaleString("en-US")}</dd></div>
          </dl>
        </>}
        {stamp && <p className="scan-date">{view.savedAt ? "Saved scan" : "Scanned"}　·　{scanDate(stamp)}</p>}
        <div className="coverage-actions">
          <button className="primary details-action" aria-expanded={details} aria-controls="coverage-details"
            onClick={() => {
              setDetails(!details);
              if (!details) requestAnimationFrame(() => document.getElementById("coverage-details")?.scrollIntoView({ block: "nearest" }));
            }}>{details ? "Hide Details" : "Show Details"}</button>
          <button className="secondary" onClick={onSettings}>Access Settings</button>
        </div>
        <div id="coverage-details" hidden={!details}>
          <bdi dir="ltr">{view.folder}</bdi>
          {view.accessLabel && <p>{view.accessLabel}</p>}
          {summary && <p>{elapsedTime(summary.seconds)} elapsed
            {summary.locations != null && " · " + summary.locations.toLocaleString("en-US") + " top-level locations handled, including skips"}</p>}
          <p>Separate items may share allocated blocks. This scan only measures files it can read.</p>
          {view.note && <p>{view.note}</p>}
          {!!view.omitted.length && <ul>{[...new Set(view.omitted)].map(path =>
            <li key={path}><bdi dir="ltr">{path}</bdi></li>)}</ul>}
        </div>
      </section>
      <footer className="status-bar">Read-only　·　No files were changed</footer>
    </>
  );
}
