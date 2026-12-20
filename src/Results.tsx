import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ROWS_PER_PAGE as PAGE,
  elapsedTime,
  size,
  skippedInRow,
} from "./model";
import type { FileTypeCategory, FileTypesPosition, Row, View, VolumeStats } from "./model";
import { enterRows, useMotion } from "./motion";
import Icon from "./Icon";
import { scanDate } from "./ScanHistory";
import Sheet from "./Sheet";
import StorageSphere from "./StorageSphere";
import { StartupVolume } from "./StorageBars";
import { FolderFacts, FolderHeading } from "./FolderDetails";
import "./results.css";

interface ResultsProps {
  view: View;
  busy: boolean;
  browseDisabled: boolean;
  picked: ReadonlySet<string>;
  onToggle: (row: Row) => void;
  onBrowse: (path: string) => void;
  backFolder?: string;
  onBack: () => void;
  onRefresh: () => void;
  onLibrary: (trigger: HTMLButtonElement) => void;
  onReveal: (path: string) => void;
  types: FileTypesPosition | null;
  onTypes: (position: FileTypesPosition | null) => void;
  onTypeParent: (path: string) => void;
  onBackToTypes?: () => void;
  page: number;
  onPage: (page: number, focus?: string) => void;
  inspected: string | null;
  onInspect: (path: string | null) => void;
  ascending: boolean;
  onSort: () => void;
  failures: ReadonlyMap<string, string>;
}

const basename = (path: string) => path.split("/").pop() || "/";
const parent = (path: string) =>
  path.substring(0, path.lastIndexOf("/")) || "/";
const count = (n: number) => n.toLocaleString("en-US");
const formatShare = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

function share(bytes: number, total: number) {
  const fraction = bytes / total;
  if (fraction > 0 && fraction < 0.001) return "<0.1%";
  if (fraction > 0.999 && fraction < 1) return ">99.9%";
  return formatShare.format(fraction);
}

function ShareMeter({ bytes, total }: { bytes: number; total: number }) {
  return (
    <span className="type-meter" aria-hidden="true">
      <span style={{ width: (total ? (bytes / total) * 100 : 0) + "%" }} />
    </span>
  );
}

function VolumeSummary({ volume }: { volume: VolumeStats | null }) {
  if (!volume)
    return (
      <p className="volume-unavailable">Volume information unavailable.</p>
    );
  const amounts = [
    { label: "Used", bytes: volume.used },
    { label: "Available", bytes: volume.available },
    { label: "Other", bytes: volume.total - volume.used - volume.available },
  ];
  return (
    <details className="volume-summary">
      <summary>
        Volume capacity · {size(volume.available)} available of{" "}
        {size(volume.total)}
      </summary>
      <div className="volume-meter" aria-hidden="true">
        {amounts.map(({ label, bytes }) => (
          <span
            key={label}
            style={{ width: (bytes / volume.total) * 100 + "%" }}
          />
        ))}
      </div>
      <ul className="volume-legend">
        {amounts.map(({ label, bytes }) => (
          <li key={label}>
            <i aria-hidden="true" />
            {label} <strong>{size(bytes)}</strong>
          </li>
        ))}
      </ul>
      <p>Shared APFS storage and system reserves can affect the Other total.</p>
    </details>
  );
}

function rowIcon(row: Row) {
  if (row.browse) return "folder";
  if (row.category === "Package") return "package";
  if (row.category === "Application") return "app";
  return "file";
}

function AllocationMap({
  view,
  total,
  selected,
  onInspect,
}: {
  view: View;
  total: number;
  selected?: string;
  onInspect: (row: Row) => void;
}) {
  const rows = view.paging?.leading ?? view.rows;
  // Native results are largest first. Keep each color tied to its path when the table sorts.
  const { leading, remainder, otherBytes } = useMemo(() => {
    const positive = rows.filter((row) => row.bytes > 0);
    const remainder = positive.slice(6);
    return {
      leading: positive.slice(0, 6),
      remainder,
      otherBytes: remainder.reduce((sum, row) => sum + row.bytes, 0),
    };
  }, [rows]);
  const active = selected && !leading.some(row => row.path === selected) ? "" : selected;
  const [more, setMore] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [otherRows, setOtherRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const remote = !!view.paging;
  const others = view.paging ? view.paging.positive - leading.length : remainder.length;
  useEffect(() => {
    if (!remote || !more) return;
    let active = true;
    setOtherRows([]);
    setError("");
    void invoke<{ rows: Row[] }>("folder_page", {
      session: view.session, page: { page, others: true },
    }).then(result => { if (active) setOtherRows(result.rows); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [remote, more, view.session, page]);
  if (!leading.length) return <p>No measured allocations to display.</p>;
  const items = leading.map((row, i) => ({
    label: row.name,
    bytes: row.bytes,
    path: row.path,
    color: (i % 3) + 1,
    activate: () => onInspect(row),
  }));
  if (others)
    items.push({
      label: count(others) + " other items",
      bytes: remote ? total - leading.reduce((sum,row) => sum + row.bytes, 0) : otherBytes,
      path: "",
      color: 4,
      activate: () => setMore(true),
    });
  return (
    <section className="allocation" aria-label="Allocation map">
      <div className="allocation-caption">
        <h2>Allocation map</h2>
        <small>Share of listed allocation</small>
      </div>
      <div className="segments">
        {items.map((item) => (
          <button
            key={item.path}
            title={item.label + " · " + size(item.bytes) + " · " + share(item.bytes, total)}
            aria-label={"Inspect " + item.label + ", " + size(item.bytes) + ", " + share(item.bytes, total) + " of listed allocation"}
            aria-current={item.path === active || undefined}
            aria-expanded={item.path === "" ? more : undefined}
            data-highlighted={hovered === item.path || undefined}
            style={{
              flexGrow: item.bytes,
              backgroundColor: `var(--bar${item.color})`,
            }}
            onClick={item.activate}
            onPointerEnter={() => setHovered(item.path)}
            onPointerLeave={() => setHovered(null)}
          />
        ))}
      </div>
      <div className="legend">
        {items.map((item) => (
          <button
            key={item.path}
            aria-current={item.path === active || undefined}
            aria-expanded={item.path === "" ? more : undefined}
            data-highlighted={hovered === item.path || undefined}
            onClick={item.activate}
            onPointerEnter={() => setHovered(item.path)}
            onPointerLeave={() => setHovered(null)}
          >
            <i style={{ background: `var(--bar${item.color})` }} />
            <span dir="auto">
              {item.label} · {size(item.bytes)} · {share(item.bytes, total)}
            </span>
          </button>
        ))}
      </div>
      {more && (
        <div className="other-items">
          <h2>Other items</h2>
          {error && <p role="alert">{error}</p>}
          {(remote ? otherRows : remainder.slice(page * PAGE, (page + 1) * PAGE)).map((row) => (
            <button
              className="map-row"
              key={row.path}
              onClick={() => {
                setMore(false);
                onInspect(row);
              }}
            >
              {row.name} · {size(row.bytes)} · {share(row.bytes, total)}
            </button>
          ))}
          <Pages page={page} total={others} onPage={setPage} />
          <button onClick={() => setMore(false)}>Close other items</button>
        </div>
      )}
    </section>
  );
}

function Pages({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.ceil(total / PAGE);
  if (pages <= 1) return null;
  return (
    <nav className="pages" aria-label="Result pages">
      <button disabled={!page} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {count(page + 1)} of {count(pages)}
      </span>
      <button disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

export default function Results({
  view,
  busy,
  browseDisabled,
  picked,
  onToggle,
  onBrowse,
  backFolder,
  onBack,
  onRefresh,
  onLibrary,
  onReveal,
  types,
  onTypes,
  onTypeParent,
  onBackToTypes,
  page,
  onPage,
  inspected,
  onInspect,
  ascending,
  onSort,
  failures,
}: ResultsProps) {
  const inspectorOpener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState<"coverage" | "inspector" | "map" | null>(
    null,
  );
  const sorted = useMemo(
    () =>
      ascending && !view.paging ? [...view.rows].sort((a, b) => a.bytes - b.bytes) : view.rows,
    [view.rows, view.paging, ascending],
  );
  const rowCount = view.paging?.count ?? sorted.length;
  const visiblePage = view.paging?.page ?? Math.min(
    page,
    Math.max(0, Math.ceil(rowCount / PAGE) - 1),
  );
  const rows = view.paging ? sorted : sorted.slice(visiblePage * PAGE, (visiblePage + 1) * PAGE);
  const selected = view.rows.find((row) => row.path === inspected) ?? rows[0];
  const total = view.paging?.total ?? view.rows.reduce((sum, row) => sum + row.bytes, 0);
  const up = view.scanRoots?.includes(view.folder) ? "/" : parent(view.folder);
  const upName = up === "/" && view.scanRoots ? "Storage overview" : basename(up);
  const overview = view.root === "/" && view.folder === "/";
  const folder = basename(view.folder);
  const omitted = [...new Set(view.paging?.omitted ?? view.omitted)].filter(
    (path) =>
      parent(path) === view.folder &&
      !view.rows.some((row) => row.path === path),
  );
  const partial = view.skipped > 0 || view.links > 0;
  const hasMap =
    !types && !view.app &&
    !overview &&
    (view.folder === view.root || view.paging?.folders || view.rows.some((row) => row.browse));
  function showInspector(opener: HTMLElement) {
    inspectorOpener.current = opener;
    setSheet("inspector");
  }
  function inspectFromMap(row: Row) {
    setSheet(null);
    if (view.paging) { onPage(0, row.path); return; }
    onPage(Math.floor(sorted.indexOf(row) / PAGE));
    onInspect(row.path);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLButtonElement>(
          '[data-inspect-path="' + CSS.escape(row.path) + '"]',
        )
        ?.focus(),
    );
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

  function showPage(next: number) {
    onPage(next);
    if (view.paging) return;
    const first = sorted[next * PAGE];
    if (!first) return;
    onInspect(first.path);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          '[data-inspect-path="' + CSS.escape(first.path) + '"]',
        )
        ?.focus(),
    );
  }
  function measured(row: Row) {
    return skippedInRow(row) > 0 && !row.bytes
      ? "Allocation unavailable"
      : size(row.bytes) + " allocated";
  }
  function checkbox(row: Row) {
    if (!row.selectable || view.root === "/") return null;
    const conflict = overlap(row.path);
    return (
      <input
        type="checkbox"
        checked={picked.has(row.path)}
        disabled={busy || Boolean(conflict)}
        title={conflict || "Include in review"}
        aria-label={"Check " + row.path}
        onChange={() => onToggle(row)}
      />
    );
  }
  function appRow(row: Row) {
    const bundle = row.path === view.root;
    return (
      <div key={row.path} className="app-item">
        {checkbox(row)}
        <button
          data-inspect-path={row.path}
          className="flat row-target"
          onClick={(event) => {
            onInspect(row.path);
            showInspector(event.currentTarget);
          }}
        >
          {bundle && view.appIcon ? (
            <img src={"data:image/png;base64," + view.appIcon} alt="" width={40} height={40} />
          ) : <Icon name={rowIcon(row)} size={19} />}
          <span className="row-copy">
            <strong dir="auto">
              {bundle ? "App bundle" : row.path.slice((view.library?.length ?? 0) + 1)}
            </strong>
            <small>
              {bundle ? <bdi>{view.app}</bdi> : row.category}
              {row.sensitive && " · May contain personal data or settings"}
              {row.category === "App cache" && " · May need to be downloaded again"}
            </small>
          </span>
          <span className="item-bytes">{size(row.bytes)} allocated</span>
          <Icon name="right" size={15} />
        </button>
      </div>
    );
  }
  const coverage = (
    <button
      className={partial ? "coverage-label flat partial-coverage" : "coverage-label flat"}
      onClick={() => setSheet("coverage")}
    >
      {partial && <Icon name="warning" size={15} />}
      {partial
        ? `Partial scan · ${count(view.skipped + view.links)} skipped`
        : "Scan Coverage"}
    </button>
  );
  const measurement = (
    <div className="measurement">
      <span>{size(total)} allocated in readable items</span>
      {partial && coverage}
    </div>
  );
  const map = (
    <AllocationMap
      view={view}
      total={total}
      selected={selected?.path}
      onInspect={inspectFromMap}
    />
  );
  const detail = selected && (
    <>
      {selected.browse ? (
        <FolderFacts row={selected} />
      ) : (
        <>
          <p className="path">{selected.path}</p>
          <p>
            {measured(selected)}
            {selected.partial > 0 && " · Incomplete"}
          </p>
        </>
      )}
      {(!selected.browse || selected.category !== "Folder") && (
        <p>{selected.reason}</p>
      )}
      {overlap(selected.path) && <p>{overlap(selected.path)}</p>}
      {failures.has(selected.path) && (
        <p className="warning">
          Last move failed. {failures.get(selected.path)}
        </p>
      )}
    </>
  );
  const reveal = selected && (
    <button
      onClick={() => {
        if (selected.browse) setSheet(null);
        onReveal(selected.path);
      }}
      disabled={busy}
    >
      <Icon name="external" size={15} />
      {selected.browse ? "Show in Finder" : "Reveal in Finder"}
    </button>
  );

  function resultRow(row: Row) {
    const skipped = skippedInRow(row);
    const unavailable = skipped > 0 && !row.bytes;
    const conflict = overlap(row.path);
    const failed = failures.has(row.path);
    const status = failed ? "Last move failed" : conflict ||
      (skipped ? count(skipped) + " skipped" : row.category);
    const name = overview && view.scanRoots ? row.path : row.name;
    const current = selected?.path === row.path;

    function activate(opener: HTMLElement) {
      if (row.browse) {
        if (!browseDisabled) onBrowse(row.path);
      } else {
        onInspect(row.path);
        showInspector(opener);
      }
    }

    return (
      <tr key={row.path} className={current ? "inspected" : undefined}
        onClick={(event) => {
          if ((event.target as Element).closest("input, button")) return;
          onInspect(row.path);
          event.currentTarget.querySelector<HTMLButtonElement>(".row-target")?.focus({ preventScroll: true });
        }}
        onDoubleClick={(event) => {
          if ((event.target as Element).closest("input, .info-cell")) return;
          activate(event.currentTarget.querySelector<HTMLButtonElement>(".row-target")!);
        }}>
        <td>
          <div className="name-cell">
            {checkbox(row)}
            <button
              className="flat row-target"
              data-inspect-path={row.path}
              aria-label={(row.browse ? "Open folder " : "Details for ") + name}
              aria-current={current || undefined}
              aria-keyshortcuts={row.browse ? "Meta+ArrowDown" : undefined}
              aria-disabled={row.browse && browseDisabled || undefined}
              title={row.browse ? row.path + " — Double-click to open" : row.path}
              onClick={(event) => {
                onInspect(row.path);
                // Keyboard and accessibility actions don't generate a double-click.
                if (event.detail === 0) activate(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (event.metaKey && event.key === "ArrowDown" && row.browse) {
                  event.preventDefault();
                  if (!event.repeat) activate(event.currentTarget);
                } else if (!event.metaKey && !event.altKey && !event.ctrlKey &&
                  (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                  event.preventDefault();
                  const tr = event.currentTarget.closest("tr");
                  const next = event.key === "ArrowDown" ? tr?.nextElementSibling : tr?.previousElementSibling;
                  const button = next?.querySelector<HTMLButtonElement>(".row-target");
                  if (button?.dataset.inspectPath) {
                    onInspect(button.dataset.inspectPath);
                    button.focus();
                  }
                }
              }}
            >
              <Icon name={rowIcon(row)} />
              <span dir="auto">{name}</span>
            </button>
          </div>
        </td>
        <td className={skipped || failed ? "warning" : undefined} title={status}>
          <span className="row-status">
            {(skipped > 0 || failed) && <Icon name="warning" size={14} />}
            <span>{status}</span>
          </span>
        </td>
        <td className="bytes">
          {unavailable ? <span aria-label="Allocation unavailable">—</span> : size(row.bytes)}
        </td>
        <td className="share-cell">
          {!unavailable && total > 0 && (
            <div>
              <ShareMeter bytes={row.bytes} total={total} />
              <span>{share(row.bytes, total)}</span>
            </div>
          )}
        </td>
        <td className="info-cell">
          <button className="flat row-finder" aria-label={"Show " + name + " in Finder"}
            title="Show in Finder" disabled={busy} onClick={(event) => {
              if (event.detail <= 1) onReveal(row.path);
            }}>
            <Icon name="external" size={16} />
          </button>
          <button className="flat row-info" aria-label={"Get Info for " + name}
            title="Get Info" onClick={(event) => {
              onInspect(row.path);
              showInspector(event.currentTarget);
            }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.2" />
              <circle cx="8" cy="5" r="0.9" fill="currentColor" />
              <path d="M7 7.5h1v3.6m-1 0h2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
        </td>
      </tr>
    );
  }

  return (
    <section
      className={
        "results " +
        (view.app ? "app-results" : overview ? "overview" : "folder-results")
      }
    >
      {view.savedAt && <div className="saved-bar">
        <span><strong>Saved scan</strong> · {scanDate(view.savedAt)} · Read-only</span>
        <button disabled={busy} onClick={onRefresh}>Scan Again</button>
      </div>}
      <header className="results-heading">
        <h1 id="result-heading" tabIndex={-1} dir="auto">
          {overview
            ? "Storage overview"
            : view.app
              ? folder.replace(/\.app$/i, "")
              : folder}
        </h1>
        {!overview && (
          <div className="result-tools">
            {hasMap && (
              <button className="map-toggle" onClick={() => setSheet("map")}>
                Allocation map
              </button>
            )}
            {view.app ? coverage : (
              <button onClick={() => setSheet("coverage")}>Scan Coverage</button>
            )}
          </div>
        )}
      </header>
      <div className="result-context">
        {!view.app && !overview && view.folder !== view.root && (
          <button
            aria-label={"Up to " + upName}
            onClick={() => onBrowse(up)}
          >
            ‹ {upName}
          </button>
        )}
        {(!view.app || view.bundlePresent) && (
          <button
            className="location-path location-target"
            disabled={busy}
            onClick={() => onReveal(view.folder)}
            title={view.folder}
            aria-label="Show current location in Finder"
            aria-describedby="result-location"
          >
            <Icon name="external" size={15} />
            <span id="result-location" dir="auto">{overview ? "Startup disk" : view.folder}</span>
          </button>
        )}
        {!view.app && (
          <div className="result-view-switch">
            {backFolder && (
              <button disabled={browseDisabled} aria-label={"Back to folder " + basename(backFolder)} onClick={onBack}>
                Back
              </button>
            )}
            {onBackToTypes && (
              <button disabled={browseDisabled} onClick={onBackToTypes}>
                Back to File Types
              </button>
            )}
            <button disabled={browseDisabled} aria-pressed={types === null} onClick={() => onTypes(null)}>
              Folders
            </button>
            <button disabled={browseDisabled} aria-pressed={types !== null} onClick={() => onTypes(types ?? { label: null, page: 0 })}>
              File Types
            </button>
          </div>
        )}
      </div>
      {types && !view.app ? (
        <>
          {overview && coverage}
          <FileTypes
            categories={view.fileTypes ?? null}
            position={types}
            onPosition={onTypes}
            busy={busy}
            onReveal={onReveal}
            onTypeParent={onTypeParent}
            onRefresh={onRefresh}
          />
        </>
      ) : view.app ? (
        <>
          {view.note && <p className="app-guidance">{view.note}</p>}
          <div className="app-list">
            {view.rows.filter((row) => row.path === view.root).map(appRow)}
          </div>
          <section className="library-section" aria-label="Possible related Library items">
            <header className="library-choice">
              <div>
                <h2>{view.library ? "Possible related items" : "Related Library items"}</h2>
                {view.library ? <small className="path">{view.library}</small> :
                  view.bundlePresent && <small>Optional · Choose your Library to check for related files.</small>}
              </div>
              {view.bundlePresent && (
                <button
                  className={!view.library ? "primary" : ""}
                  onClick={(event) => onLibrary(event.currentTarget)}
                >
                  Choose Library…
                </button>
              )}
            </header>
            {view.library && (
              <div className="library-safety">
                <Icon name="warning" size={15} />
                <p>An exact match for {view.app} is not a safety guarantee.</p>
              </div>
            )}
            <div className="app-list">
              {rows.filter((row) => row.path !== view.root).map(appRow)}
            </div>
            {view.library && view.rows.every((row) => row.path === view.root) && (
              <p className="library-empty">No related items found in the accessible locations checked.</p>
            )}
          </section>
        </>
      ) : (
        <>
          {overview ? (
            <div className="disk-overview">
              {view.volume && view.volume.total > 0 && (
                <StorageSphere scanning={false} free={view.volume.available / view.volume.total} />
              )}
              <div className="disk-stats">
                <p className="scan-summary">
                  {view.savedAt ? "At time of scan" : "Scan complete · Read-only"}{view.accessLabel && " · " + view.accessLabel}
                  {view.scanSummary &&
                    " · " + elapsedTime(view.scanSummary.seconds) + " elapsed"}
                </p>
                <StartupVolume volume={view.volume} />
                <section className="overview-ledger" aria-label="Scanned locations">
                  <div className="overview-total">
                    <div>
                      <h2>
                        {view.scanSummary
                          ? count(view.scanSummary.examined) + " entries examined"
                          : count(view.rows.length) + " locations listed"}
                      </h2>
                      {view.scanSummary?.locations != null && (
                        <small>
                          {count(view.scanSummary.locations)} top-level locations handled, including skips
                        </small>
                      )}
                    </div>
                    {coverage}
                  </div>
                  {view.scanSummary?.allocated != null && (
                    <div className="overview-measurement">
                      <strong>{size(view.scanSummary.allocated)} allocated in measured files</strong>
                      <small>Hard links count once. APFS clones can share blocks.</small>
                    </div>
                  )}
                </section>
              </div>
            </div>
          ) : (
            <div className="full-measurement">{measurement}</div>
          )}
          {hasMap && <div className="full-map">{map}</div>}
          <div className="table-layout" ref={list}>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col" className="status-heading">Status</th>
                    <th
                      scope="col"
                      className="size-heading"
                      aria-sort={ascending ? "ascending" : "descending"}
                    >
                      <button className="sort flat" aria-label="Sort by allocated size" onClick={onSort}>
                        {ascending ? "Size: smallest first" : "Allocated size"}
                        <span className={ascending ? "ascending" : ""}>
                          <Icon name="down" size={13} />
                        </span>
                      </button>
                    </th>
                    <th scope="col" className="share-cell">Share<span className="sr-only"> of listed allocation</span></th>
                    <th scope="col" className="info-cell"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(resultRow)}
                  {visiblePage ===
                    Math.max(0, Math.ceil(rowCount / PAGE) - 1) &&
                    omitted.map((path) => (
                      <tr key={path}>
                        <td>
                          <div className="name-cell">
                            <Icon name="warning" />
                            <span title={path}>{basename(path)}</span>
                          </div>
                        </td>
                        <td className="warning" title="Skipped · not counted">Skipped</td>
                        <td className="bytes">—</td>
                        <td className="share-cell" />
                        <td />
                      </tr>
                    ))}
                </tbody>
              </table>
              {!sorted.length && (
                <p className="empty">
                  {partial
                    ? "No readable items to show at this level."
                    : "No items to review here."}
                </p>
              )}
              <Pages
                page={visiblePage}
                total={rowCount}
                onPage={showPage}
              />
            </div>
          </div>
          {!overview && <div className="compact-measurement">{measurement}</div>}
          {view.note && <p>{view.note}</p>}
        </>
      )}
      {sheet === "coverage" && (
        <Sheet
          title="Scan coverage"
          className="coverage-sheet"
          action={(!view.app || view.bundlePresent) && (
            <button className="primary" onClick={() => {
              setSheet(null);
              onRefresh();
            }}>Scan again</button>
          )}
          closeLabel="Back to Results"
          onClose={() => setSheet(null)}
        >
          <p className="path">{view.folder}</p>
          <dl className="coverage-counts">
            <div><dt>Allocated size</dt><dd>{size(total)}</dd></div>
            <div><dt>Listed items</dt><dd>{count(rowCount)}</dd></div>
            <div><dt>Inaccessible, unsupported or out of scope</dt><dd>{count(view.skipped)}</dd></div>
            <div><dt>Symbolic links skipped</dt><dd>{count(view.links)}</dd></div>
          </dl>
          <small>Separate items may share allocated blocks.</small>
          {!!view.omitted.length && (
            <ul className="sheet-list">
              {[...new Set(view.omitted)].map((path) => (
                <li key={path}>
                  <Icon name="warning" />
                  <span className="path">{path}</span>
                </li>
              ))}
            </ul>
          )}
          {view.note && <p>{view.note}</p>}
          {!view.app && view.volume !== undefined && (
            <VolumeSummary volume={view.volume} />
          )}
        </Sheet>
      )}
      {sheet === "inspector" && selected && (
        <Sheet
          title={
            selected.browse
              ? "Folder details for " + selected.name
              : selected.name
          }
          heading={
            selected.browse ? <FolderHeading row={selected} /> : undefined
          }
          className={selected.browse ? "folder-sheet" : undefined}
          closeLabel={selected.browse ? "Close" : "Back"}
          returnFocus={inspectorOpener.current}
          onClose={() => setSheet(null)}
          action={reveal}
        >
          {detail}
        </Sheet>
      )}
      {sheet === "map" && (
        <Sheet title="Allocation map" onClose={() => setSheet(null)}>
          {map}
        </Sheet>
      )}
    </section>
  );
}

const typeLabels: Record<string, string> = {
  Packages: "Apps & libraries",
  Other: "Other files",
};
const TYPE_PAGE = 30;

function FileTypes({
  categories,
  busy,
  onReveal,
  onTypeParent,
  onRefresh,
  position,
  onPosition,
}: {
  categories: FileTypeCategory[] | null;
  busy: boolean;
  onReveal: (path: string) => void;
  onTypeParent: (path: string) => void;
  onRefresh: () => void;
  position: FileTypesPosition;
  onPosition: (position: FileTypesPosition) => void;
}) {
  const active = categories?.find((category) => category.label === position.label);
  const page = Math.min(position.page, Math.max(0, Math.ceil((active?.items.length ?? 0) / TYPE_PAGE) - 1));
  const heading = useRef<HTMLHeadingElement>(null);
  const ledger = useRef<HTMLElement>(null);
  useMotion(ledger, [active, page], (root) => {
    enterRows(root, ".ledger-caption, .type-note, .result-empty, .type-category, .type-file");
  });
  const total = categories?.reduce((bytes, category) => bytes + category.bytes, 0) ?? 0;
  const start = page * TYPE_PAGE;
  const displayLabel = (label: string) => typeLabels[label] ?? label;
  const itemCount = (category: FileTypeCategory) =>
    count(category.count) + (category.label === "Packages"
      ? category.count === 1 ? " package" : " packages"
      : category.count === 1 ? " file" : " files");

  function showCategory(category: FileTypeCategory) {
    onPosition({ label: category.label, page: 0 });
    requestAnimationFrame(() => heading.current?.focus());
  }

  return (
    <section ref={ledger} className="result-ledger type-ledger" aria-labelledby="file-types-heading">
      {active && <button className="result-control" disabled={busy} onClick={() => {
        onPosition({ label: null, page: 0 });
        const label = active.label;
        requestAnimationFrame(() =>
          document.getElementById("file-type-" + label)?.focus());
      }}>‹ All file types</button>}
      <div className="ledger-caption">
        <h2 id="file-types-heading" tabIndex={-1} ref={heading}>
          {active ? displayLabel(active.label) : "File types"}
        </h2>
        {categories && (
          <span>{active ? itemCount(active) + " · " + size(active.bytes) : size(total) + " scanned"}</span>
        )}
      </div>
      {!categories ? (
        <p className="result-empty">
          Scan this folder again to update its file types.{" "}
          <button className="result-control" disabled={busy} onClick={onRefresh}>Scan again</button>
        </p>
      ) : active ? (
        <>
          <p className="type-note">
            {active.items.length < active.count
              ? "Largest " + count(active.items.length) + " available paths shown. Totals include all scanned items in this category."
              : "Largest first. Open an item’s folder to review it in context."}
          </p>
          <ul>
            {active.items.slice(start, start + TYPE_PAGE).map((item) => (
              <li className="type-file" key={item.path}>
                <details className="file-location">
                  <summary title={item.path} aria-label={"Full path for " + item.path}>
                    <Icon name="right" size={13} />
                    <span className="item-text">
                      <b dir="auto">{basename(item.path)}</b>
                      <span className="type-path" dir="rtl"><bdi dir="ltr">{parent(item.path)}</bdi></span>
                    </span>
                  </summary>
                  <p className="path" dir="ltr">{item.path}</p>
                </details>
                <span className="item-bytes">{size(item.bytes)}</span>
                <div className="type-actions">
                  <button className="result-control" disabled={busy} onClick={() => onReveal(item.path)}
                    title="Show in Finder" aria-label={"Show " + item.path + " in Finder"}><Icon name="external" size={15} /><span>Show in Finder</span></button>
                  <button className="result-control" data-type-item={item.path} disabled={busy} onClick={() => onTypeParent(item.path)}
                    title="Open containing folder" aria-label={"Open containing folder for " + item.path}><Icon name="folder" size={15} /><span>Open folder</span></button>
                </div>
              </li>
            ))}
          </ul>
          {active.items.length > TYPE_PAGE && (
            <nav className="result-pages" aria-label="File type pages">
              <button className="result-control" disabled={busy || page === 0} onClick={() => {
                onPosition({ label: active.label, page: page - 1 });
                heading.current?.focus();
              }}>Previous</button>
              <span>Page {page + 1} of {Math.ceil(active.items.length / TYPE_PAGE)}</span>
              <button className="result-control" disabled={busy || start + TYPE_PAGE >= active.items.length} onClick={() => {
                onPosition({ label: active.label, page: page + 1 });
                heading.current?.focus();
              }}>Next</button>
            </nav>
          )}
        </>
      ) : categories.length ? (
        <>
          <p className="type-note">Grouped by file extension. App bundles and libraries are counted as single items. Hard-linked files are counted once.</p>
          <ul>
            {categories.map((category) => (
              <li className="type-category" key={category.label}>
                <button type="button" className="type-category-button"
                  id={"file-type-" + category.label}
                  disabled={busy} onClick={() => showCategory(category)}>
                  <span className="item-text">
                    <b>{displayLabel(category.label)}</b>
                    <span>{itemCount(category)}</span>
                  </span>
                  <ShareMeter bytes={category.bytes} total={total} />
                  <span className="item-bytes type-allocation">
                    {size(category.bytes)}
                    {total > 0 && (
                      <small title="Share of file-type allocation">
                        {share(category.bytes, total)}<span className="sr-only"> of file-type allocation</span>
                      </small>
                    )}
                  </span>
                  <Icon name="right" size={15} />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="result-empty">No readable files or packages in this scan.</p>}
    </section>
  );
}
