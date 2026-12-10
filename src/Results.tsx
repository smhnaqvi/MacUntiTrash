import { Fragment, useMemo, useRef, useState } from "react";
import { ROWS_PER_PAGE as PAGE, size } from "./model";
import type { Row, View, VolumeStats } from "./model";
import "./results.css";

interface ResultsProps {
  view: View;
  busy: boolean;
  picked: ReadonlySet<string>;
  onToggle: (row: Row) => void;
  onBrowse: (path: string) => void;
  onRefresh: () => void;
  onLibrary: () => void;
  onReveal: (row: Row) => void;
  page: number;
  onPage: (page: number) => void;
  inspected: string | null;
  onInspect: (path: string | null) => void;
  failures: ReadonlyMap<string, string>;
}

const basename = (path: string) => path.split("/").pop() || "/";
const parent = (path: string) =>
  path.substring(0, path.lastIndexOf("/")) || "/";
const count = (n: number) => n.toLocaleString("en-US");

const paths = {
  folder: "M2 5h5.5l2 2H18v9H2z M2 7h8",
  file: "M5 2h7l4 4v12H5z M12 2v5h4",
  film: "M2 4h16v12H2z M5.5 4v12 M14.5 4v12 M2 8h3 M2 12h3 M15 8h3 M15 12h3",
  build: "m10 2 7.5 4L10 10 2.5 6z M2.5 10 10 14l7.5-4 M2.5 14l7.5 4 7.5-4",
  app: "M3 3h14v14H3z M3 7h14 M5.5 5h.2 M8 5h.2",
  cache: "M3 4h14v4H3z M4 8v9h12V8 M8 11h4",
  settings:
    "M3 5h4 M11 5h6 M3 10h8 M15 10h2 M3 15h2 M9 15h8 M7 3v4 M13 8v4 M7 13v4",
  up: "m12.5 4-6 6 6 6",
  open: "m7.5 4 6 6-6 6",
  refresh: "M16.5 8a6.7 6.7 0 1 0 .1 4 M16.5 3.5V8H12",
  reveal: "M10 4h6v6 M16 4l-8 8 M8 5H4v11h11v-4",
  info: "M10 9v5 M10 6v.25 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z",
};
function Glyph({ icon }: { icon: keyof typeof paths }) {
  return (
    <svg
      className="result-glyph"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[icon]} />
    </svg>
  );
}

function appearance(row: Row): {
  icon: keyof typeof paths;
  tone: string;
  label: string;
} {
  switch (row.category) {
    case "Cargo incremental build":
      return { icon: "build", tone: "violet", label: "Cargo build output" };
    case "Folder":
      return { icon: "folder", tone: "blue", label: "Folder" };
    case "App cache":
      return { icon: "cache", tone: "aqua", label: "App cache" };
    case "Application":
      return { icon: "app", tone: "violet", label: "Application" };
    case "App preferences":
      return { icon: "settings", tone: "slate", label: "Preferences" };
    case "Application data":
    case "Private container":
      return { icon: "folder", tone: "blue", label: row.category };
    case "File":
      if (/\.(mov|mp4|m4v|mkv|avi)$/i.test(row.name)) {
        return {
          icon: "film",
          tone: "aqua",
          label: row.name.split(".").pop()!.toUpperCase() + " file",
        };
      }
      break;
  }
  return { icon: "file", tone: "slate", label: row.category };
}

function shortEffect(row: Row): string {
  switch (row.category) {
    case "Cargo incremental build":
      return "The next build may take longer.";
    case "File":
      return /\.(mov|mp4|m4v|mkv|avi)$/i.test(row.name)
        ? "Review the original in Finder."
        : "";
    case "Application":
      return "Reinstall to use this app again.";
    case "App cache":
      return "May be rebuilt or downloaded again.";
    case "App preferences":
      return "Settings may reset.";
    case "Application data":
    case "Private container":
      return "May contain your only copy of a project.";
    default:
      return "";
  }
}

function Composition({
  rows,
  inspected,
  inspect,
  busy,
}: {
  rows: Row[];
  busy: boolean;
  inspected: string | null;
  inspect: (row: Row) => void;
}) {
  const [morePage, setMorePage] = useState<number | null>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const sum = useMemo(() => rows.reduce((a, r) => a + r.bytes, 0), [rows]);
  if (!sum) return null;
  const leading = rows.slice(0, 6).filter((r) => r.bytes / sum >= 0.04);
  const remainder = sum - leading.reduce((a, r) => a + r.bytes, 0);
  const remainingItems = rows.length - leading.length;
  const narrowRemainder = remainder / sum < 0.04;
  const moreLabel =
    count(remainingItems) +
    (remainingItems === 1 ? " other item" : " other items");
  const moreStart = leading.length + (morePage ?? 0) * 6;
  return (
    <section
      className="composition"
      aria-label="Distribution of reported item sizes"
    >
      <div className="composition-caption">
        <h2>Share of item sizes</h2>
        <span title="Sum of the listed item sizes. Separate items can share blocks on disk.">
          {size(sum)}{" "}
          <span>
            across {count(rows.length)} {rows.length === 1 ? "item" : "items"}
          </span>
        </span>
      </div>
      <div className="allocation-bar">
        {leading.map((row) => {
          const pct = row.bytes / sum;
          const percent = new Intl.NumberFormat("en-US", {
            style: "percent",
            maximumFractionDigits: 0,
          }).format(pct);
          return (
            <button
              type="button"
              className={"allocation-segment tone-" + appearance(row).tone}
              disabled={busy}
              key={row.path}
              style={{ width: 100 * pct + "%" }}
              aria-label={
                "Inspect " +
                row.name +
                ", " +
                size(row.bytes) +
                ", " +
                percent +
                " of item sizes"
              }
              aria-current={inspected === row.path ? "true" : undefined}
              title={row.name + " · " + size(row.bytes)}
              onClick={() => {
                setMorePage(null);
                inspect(row);
              }}
            >
              {pct >= 0.17 && (
                <span className="segment-name" dir="auto">
                  {row.name}
                </span>
              )}
              {pct >= 0.1 && <span className="segment-percent">{percent}</span>}
            </button>
          );
        })}
        {remainder > 0 && !narrowRemainder && (
          <button
            type="button"
            ref={moreTrigger}
            className="allocation-segment allocation-other"
            disabled={busy}
            style={{ width: (100 * remainder) / sum + "%" }}
            aria-expanded={morePage !== null}
            title={"Inspect " + moreLabel}
            aria-label={"Inspect " + moreLabel}
            onClick={() => setMorePage(morePage === null ? 0 : null)}
          >
            {remainder / sum >= 0.14 && (
              <span>{count(remainingItems)} more</span>
            )}
          </button>
        )}
        {remainder > 0 && narrowRemainder && (
          <span
            className="allocation-tail"
            aria-hidden="true"
            style={{ width: (100 * remainder) / sum + "%" }}
          />
        )}
      </div>
      <div className="allocation-scale" aria-hidden="true">
        <span>0%</span>
        <span>25%</span>
        <span>50%</span>
        <span>75%</span>
        <span>100%</span>
      </div>
      {remainingItems > 0 && narrowRemainder && (
        <button
          type="button"
          ref={moreTrigger}
          className="allocation-tail-control"
          disabled={busy}
          aria-expanded={morePage !== null}
          onClick={() => setMorePage(morePage === null ? 0 : null)}
        >
          {moreLabel} · {size(remainder)}
        </button>
      )}
      {morePage !== null && (
        <div className="allocation-remainder">
          <div className="smaller-title">
            <strong>Other items</strong>
            <button
              className="result-control"
              disabled={busy}
              onClick={() => {
                setMorePage(null);
                moreTrigger.current?.focus();
              }}
            >
              Close
            </button>
          </div>
          {rows.slice(moreStart, moreStart + 6).map((row) => (
            <button
              key={row.path}
              className="smaller-item"
              disabled={busy}
              onClick={() => {
                setMorePage(null);
                inspect(row);
              }}
            >
              <span dir="auto">{row.name}</span>
              <b>{size(row.bytes)}</b>
            </button>
          ))}
          {remainingItems > 6 && (
            <div className="result-pages">
              <button
                className="result-control"
                disabled={busy || !morePage}
                onClick={() => setMorePage(morePage - 1)}
              >
                Previous
              </button>
              <span>
                {morePage + 1} of {count(Math.ceil(remainingItems / 6))}
              </span>
              <button
                className="result-control"
                disabled={busy || moreStart + 6 >= rows.length}
                onClick={() => setMorePage(morePage + 1)}
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function VolumeSummary({ volume }: { volume: VolumeStats | null }) {
  if (!volume) return <p className="volume-unavailable">Volume information unavailable.</p>;
  const amounts = [
    { label: "Used", bytes: volume.used },
    { label: "Available", bytes: volume.available },
    { label: "Other", bytes: volume.total - volume.used - volume.available },
  ];
  return (
    <details className="volume-summary">
      <summary>Volume capacity · {size(volume.available)} available of {size(volume.total)}</summary>
      <div className="volume-meter" aria-hidden="true">
        {amounts.map(({ label, bytes }) => (
          <span key={label} style={{ width: (bytes / volume.total) * 100 + "%" }} />
        ))}
      </div>
      <ul className="volume-legend">
        {amounts.map(({ label, bytes }) => (
          <li key={label}><i aria-hidden="true" />{label} <strong>{size(bytes)}</strong></li>
        ))}
      </ul>
      <p>Shared APFS storage and system reserves can affect the Other total.</p>
    </details>
  );
}

function ScopeNotice({ view }: { view: View }) {
  if (!view.skipped && !view.links) return null;
  return (
    <details className="result-coverage">
      <summary>
        <Glyph icon="info" />
        <span>{view.skipped ? "Partial scan" : "Symbolic links skipped"}</span>
        <span className="coverage-count">
          {count(view.skipped + view.links)}{" "}
          {view.skipped + view.links === 1 ? "entry" : "entries"} omitted
        </span>
      </summary>
      {view.skipped > 0 && (
        <p>
          {count(view.skipped)} unavailable, inaccessible or unsupported{" "}
          {view.skipped === 1 ? "entry was" : "entries were"} omitted from the
          sizes shown.
        </p>
      )}
      {view.links > 0 && (
        <p>
          {count(view.links)} symbolic{" "}
          {view.links === 1 ? "link was" : "links were"} skipped.
        </p>
      )}
      {view.omitted?.length > 0 && (
        <>
          <p>Recorded paths</p>
          <ul>
            {[...new Set(view.omitted)].map((path) => (
              <li key={path} dir="auto">
                {path}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

export default function Results({
  view,
  busy,
  picked,
  onToggle,
  onBrowse,
  onRefresh,
  onLibrary,
  onReveal,
  page,
  onPage,
  inspected,
  onInspect,
  failures,
}: ResultsProps) {
  const list = useRef<HTMLDivElement>(null);
  const pageCount = Math.max(1, Math.ceil(view.rows.length / PAGE));
  const visiblePage = Math.min(page, pageCount - 1);
  const rows = view.rows.slice(visiblePage * PAGE, (visiblePage + 1) * PAGE);
  const isApp = Boolean(view.app);
  const protectedKinds = [
    "Application data",
    "App preferences",
    "Private container",
  ];
  const groups = isApp
    ? [
        {
          title: "Application & cache",
          entries: rows.filter((r) => !protectedKinds.includes(r.category)),
        },
        {
          title: "Settings & personal data",
          entries: rows.filter((r) => protectedKinds.includes(r.category)),
        },
      ]
    : [{ title: "", entries: rows }];
  function inspectFromMap(row: Row) {
    onPage(Math.floor(view.rows.indexOf(row) / PAGE));
    onInspect(row.path);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLButtonElement>(
          '[data-inspect-path="' + CSS.escape(row.path) + '"]',
        )
        ?.focus(),
    );
  }
  function showPage(next: number) {
    onPage(next);
    requestAnimationFrame(() => {
      list.current
        ?.querySelector<HTMLButtonElement>("[data-inspect-path]")
        ?.focus({ preventScroll: true });
      list.current?.scrollIntoView({ block: "start" });
    });
  }
  const pickedParents = useMemo(() => {
    const ancestors = new Set<string>();
    for (const p of picked) {
      let ancestor = parent(p);
      while (ancestor !== "/") {
        ancestors.add(ancestor);
        ancestor = parent(ancestor);
      }
    }
    return ancestors;
  }, [picked]);
  function overlap(path: string) {
    if (pickedParents.has(path)) return "Contains an item already selected.";
    let ancestor = parent(path);
    while (ancestor !== "/") {
      if (picked.has(ancestor)) return "Included in a selected folder.";
      ancestor = parent(ancestor);
    }
    return "";
  }

  return (
    <section className="results">
      <div className="result-location">
        <div className={"location-icon tone-" + (isApp ? "violet" : "blue")}>
          <Glyph icon={isApp ? "app" : "folder"} />
        </div>
        <div className="location-text">
          <h1 id="result-heading" tabIndex={-1} dir="auto">
            {view.folder === "/" ? "Startup disk" : basename(view.folder)}
          </h1>
          <div className="location-path" title={view.folder} dir="ltr">
            {view.folder}
          </div>
          {isApp && <div className="bundle-id">{view.app}</div>}
        </div>
        <div className="location-actions">
          {view.folder !== view.root && (
            <button
              className="result-control"
              disabled={busy}
              onClick={() => onBrowse(parent(view.folder))}
            >
              <Glyph icon="up" /> Up one folder
            </button>
          )}
          {(!isApp || view.bundlePresent) && (
            <button
              className="result-control"
              aria-label="Scan again"
              title="Scan again"
              disabled={busy}
              onClick={onRefresh}
            >
              <Glyph icon="refresh" />
            </button>
          )}
        </div>
      </div>
      {isApp && (
        <section className="app-scope">
          <div>
            <h2>
              {view.library
                ? "Library included"
                : view.bundlePresent
                  ? "Library access"
                  : "Review scope"}
            </h2>
            <p>
              {view.library ||
                (view.bundlePresent
                  ? "Choose your user Library to check for matching caches, settings and app data."
                  : "Only the application bundle was reviewed.")}
            </p>
          </div>
          {view.bundlePresent && (
            <button
              disabled={busy}
              className="result-control"
              onClick={onLibrary}
            >
              {view.library ? "Change Library…" : "Choose user Library…"}
            </button>
          )}
          {view.note && <p className="scope-note">{view.note}</p>}
        </section>
      )}
      {!isApp && view.volume !== undefined && <VolumeSummary volume={view.volume} />}
      {!isApp && (
        <Composition
          key={view.session}
          busy={busy}
          rows={view.rows}
          inspected={inspected}
          inspect={inspectFromMap}
        />
      )}
      {!isApp && view.note && (
        <p className="folder-note" role="status">
          {view.note}
        </p>
      )}
      <ScopeNotice key={"scope-" + view.session} view={view} />
      <div className="result-ledger" ref={list}>
        <div className="ledger-caption">
          <h2>{isApp ? "Application files" : "Folder contents"}</h2>
          <span>
            {isApp ? count(view.rows.length) + " items" : "Largest first"}
            {pageCount > 1 &&
              " · " +
                count(visiblePage * PAGE + 1) +
                "–" +
                count(visiblePage * PAGE + rows.length) +
                " of " +
                count(view.rows.length)}
          </span>
        </div>
        {view.rows.length === 0 && (
          <p className="result-empty">
            {view.skipped
              ? "No readable items to show at this level."
              : "No items to review here."}
          </p>
        )}
        {groups
          .filter((group) => group.entries.length)
          .map((group) => (
            <Fragment key={group.title}>
              {group.title && <h3 className="app-group">{group.title}</h3>}
              <ul className="item-list">
                {group.entries.map((row) => {
                  const look = appearance(row);
                  const open = inspected === row.path;
                  const conflict = overlap(row.path);
                  const failure = failures.get(row.path);
                  const effect = shortEffect(row);
                  return (
                    <li
                      key={row.path}
                      className={
                        "result-item tone-" +
                        look.tone +
                        (open ? " is-inspected" : "")
                      }
                    >
                      <div className="item-line">
                        <div className="item-select">
                          {row.selectable && (
                            <input
                              type="checkbox"
                              checked={picked.has(row.path)}
                              aria-label={
                                "Select " + row.category + ": " + row.path
                              }
                              title={conflict || "Include in review"}
                              disabled={busy || Boolean(conflict)}
                              onChange={() => onToggle(row)}
                            />
                          )}
                        </div>
                        <button
                          className="item-inspect"
                          disabled={busy}
                          data-inspect-path={row.path}
                          aria-expanded={open}
                          aria-label={"Inspect " + row.name + ", " + look.label}
                          onClick={() => onInspect(open ? null : row.path)}
                        >
                          <span className="file-icon">
                            <Glyph icon={look.icon} />
                          </span>
                          <span className="item-text">
                            <b dir="auto">{row.name}</b>
                            <span>
                              {isApp ? basename(parent(row.path)) + " · " : ""}
                              {look.label}
                              {row.partial > 0 && " · Incomplete"}
                            </span>
                          </span>
                        </button>
                        <span className="item-effect">{effect}</span>
                        <span className="item-bytes">{size(row.bytes)}</span>
                        {row.browse ? (
                          <button
                            className="row-open"
                            disabled={busy}
                            onClick={() => onBrowse(row.path)}
                            title={"Open " + row.name}
                            aria-label={"Open folder " + row.name}
                          >
                            <Glyph icon="open" />
                          </button>
                        ) : (
                          <span />
                        )}
                      </div>
                      {conflict && <p className="item-message">{conflict}</p>}
                      {failure && (
                        <p className="item-message is-failed">
                          <strong>Last move failed.</strong> {failure}
                        </p>
                      )}
                      {open && (
                        <div className="item-inspector">
                          <div>
                            <p>{row.reason}</p>
                            <p className="inspector-path" dir="ltr">
                              {row.path}
                            </p>
                          </div>
                          <button
                            className="result-control"
                            disabled={busy}
                            onClick={() => onReveal(row)}
                            aria-label={"Reveal " + row.path + " in Finder"}
                          >
                            <Glyph icon="reveal" /> Show in Finder
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Fragment>
          ))}
        {pageCount > 1 && (
          <nav className="result-pages" aria-label="Result pages">
            <button
              className="result-control"
              disabled={busy || !visiblePage}
              onClick={() => showPage(visiblePage - 1)}
            >
              Previous
            </button>
            <span>
              Page {count(visiblePage + 1)} of {count(pageCount)}
            </span>
            <button
              className="result-control"
              disabled={busy || visiblePage + 1 === pageCount}
              onClick={() => showPage(visiblePage + 1)}
            >
              Next
            </button>
          </nav>
        )}
      </div>
    </section>
  );
}
