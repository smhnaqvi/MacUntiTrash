import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  allocationRows,
  ROWS_PER_PAGE as PAGE,
  size,
  skippedInRow,
  tinyAllocation,
} from "./model";
import type { FileTypeCategory, FileTypesPosition, Revealed, Row, View } from "./model";
import { enterRows, useMotion } from "./motion";
import Icon from "./Icon";
import { scanDate } from "./ScanHistory";
import Sheet from "./Sheet";
import Ring, { type Sector } from "./Ring";
import Coverage from "./Coverage";
import { ancestors } from "./Breadcrumbs";
import { FolderFacts, FolderHeading } from "./FolderDetails";
import "./results.css";

interface ResultsProps {
  disk: string;
  view: View;
  busy: boolean;
  browseDisabled: boolean;
  picked: ReadonlySet<string>;
  onToggle: (row: Row) => void;
  onBrowse: (path: string) => void;
  coverageOpen: boolean;
  onCoverage: (trigger: HTMLElement) => void;
  onSettings: () => void;
  onRefresh: () => void;
  onLibrary: (trigger: HTMLButtonElement) => void;
  onReveal: (path: string) => void;
  types: FileTypesPosition | null;
  onTypes: (position: FileTypesPosition | null) => void;
  onTypeParent: (path: string) => void;
  onBackToTypes?: () => void;
  page: number;
  onPage: (page: number, focus?: string, revealed?: Revealed) => void;
  revealed: Revealed;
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
  minimumFractionDigits: 1,
});

function share(bytes: number, total: number) {
  const fraction = bytes / total;
  if (tinyAllocation(bytes, total)) return "<0.1%";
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

function rowIcon(row: Row) {
  if (row.browse) return "folder";
  if (row.category === "Package") return "package";
  if (row.category === "Application") return "app";
  return "file";
}

function OtherItems({ view, remainder, total, others, onInspect }: {
  view: View;
  remainder: Row[];
  total: number;
  others: number;
  onInspect: (row: Row) => void;
}) {
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState<{ page: number; rows: Row[] }>();
  const list = useRef<HTMLDivElement>(null);
  const focusPage = useRef(false);
  const [error, setError] = useState("");
  const remote = !!view.paging;
  useEffect(() => {
    if (!remote) return;
    let active = true;
    setError("");
    setError("");
    void invoke<{ rows: Row[] }>("folder_page", {
      session: view.session, page: { page, others: true },
    }).then(result => { if (active) setLoaded({ page, rows: result.rows }); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [remote, view.session, page]);
  const rows = remote ? loaded?.page === page ? loaded.rows : null
    : remainder.slice(page * PAGE, (page + 1) * PAGE);
  useLayoutEffect(() => {
    if (!focusPage.current || !rows) return;
    focusPage.current = false;
    list.current?.querySelector("button")?.focus();
  }, [rows]);
  return (
    <div className="other-items">
      <div className="other-list" ref={list} data-paged={others > PAGE || undefined}>
        {!rows && !error && <p role="status">Loading items…</p>}
        {error && <p role="alert">{error}</p>}
        {rows?.map((row) => (
          <button className="map-row" key={row.path} onClick={() => onInspect(row)}
            onKeyDown={event => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const next = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
              if (next instanceof HTMLButtonElement) next.focus();
            }}>
            <bdi title={row.path}>{row.name}</bdi>{" "}
            <span className="item-bytes">{size(row.bytes)}</span>{" "}
            <span className="share-cell">{share(row.bytes, total)}</span>
          </button>
        ))}
      </div>
      <Pages page={page} total={others} onPage={next => {
        focusPage.current = true;
        setPage(next);
      }} />
    </div>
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
  disk,
  view,
  busy,
  browseDisabled,
  picked,
  onToggle,
  onBrowse,
  coverageOpen,
  onCoverage,
  onSettings,
  onRefresh,
  onLibrary,
  onReveal,
  types,
  onTypes,
  onTypeParent,
  onBackToTypes,
  page,
  onPage,
  revealed,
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
  const sorted = useMemo(() => allocationRows(view, revealed, picked, failures, ascending),
    [view, ascending, revealed, picked, failures]);
  const rowCount = view.paging?.count ?? view.rows.length;
  const visibleCount = view.paging?.visibleCount ?? sorted.length;
  const visiblePage = view.paging?.page ?? Math.min(
    page,
    Math.max(0, Math.ceil(visibleCount / PAGE) - 1),
  );
  const rows = view.paging ? sorted : sorted.slice(visiblePage * PAGE, (visiblePage + 1) * PAGE);
  const selected = view.rows.find((row) => row.path === inspected) ?? rows[0];
  const total = view.paging?.total ?? view.rows.reduce((sum, row) => sum + row.bytes, 0);
  const paths = ancestors(view);
  const up = paths[paths.length - 1];
  const upName = !up ? "Scan root" : up === "/" ? disk : basename(up);
  const overview = view.root === "/" && view.folder === "/";
  const folder = basename(view.folder);
  const omitted = [...new Set(view.paging?.omitted ?? view.omitted)].filter(
    (path) =>
      parent(path) === view.folder &&
      !view.rows.some((row) => row.path === path),
  );
  const partial = view.skipped > 0 || view.links > 0;
  type Preview = Row | "others" | null;
  const [hover, setHover] = useState<Preview>(null);
  const [focus, setFocus] = useState<Preview>(null);
  const preview = hover ?? focus;
  const groupPreview = preview === "others";
  const highlighted = groupPreview ? undefined : preview ?? selected;
  useLayoutEffect(() => {
    setHover(null);
    if (!list.current?.contains(document.activeElement)) setFocus(null);
  }, [view, types, visiblePage, coverageOpen]);
  // The chart always uses the same descending snapshot, independent of
  // sorting, paging and any small items revealed for inspection.
  const positive = useMemo(
    () => (view.paging?.leading ?? view.rows).filter(row => row.bytes > 0).sort((a, b) => b.bytes - a.bytes),
    [view.rows, view.paging],
  );
  const leading = positive.slice(0, 6).filter(row => !tinyAllocation(row.bytes, total));
  const otherCount = (view.paging?.positive ?? positive.length) - leading.length;
  const otherBytes = total - leading.reduce((sum, row) => sum + row.bytes, 0);
  const groupedLabel = "Other Items (" + count(otherCount) + ") · " + size(otherBytes);
  const inOthers = (row: Row) => row.bytes > 0 && !leading.some(item => item.path === row.path);
  const groupedRow = highlighted && inOthers(highlighted) && otherCount > 1;
  const color = (row: Row) => {
    const index = leading.findIndex(item => item.path === row.path);
    return row.bytes > 0 ? `var(--d${index < 0 ? 6 : index})` : "transparent";
  };
  const typeTotal = view.fileTypes?.reduce((sum, item) => sum + item.bytes, 0) ?? 0;
  // Coverage always describes the whole location. Keep the original type
  // selection mounted only for returning to its list or detail page.
  const ringTypes = coverageOpen ? null : types;
  const sectors: Sector[] = ringTypes ? (typeTotal > 0 ? view.fileTypes ?? [] : []).map((item, i) => ({
    key: item.label, fraction: item.bytes / typeTotal, color: `var(--d${i % 7})`,
    selected: item.label === ringTypes.label,
    select: () => {
      onTypes({ label: item.label, page: 0 });
      requestAnimationFrame(() => document.getElementById("file-types-heading")?.focus());
    },
  })) : total > 0 ? leading.map(row => ({
    key: row.path, color: color(row), fraction: row.bytes / total, selected: highlighted?.path === row.path,
    select: () => inspectFromMap(row),
    preview: (active: boolean) => setHover(active ? row : null),
  })) : [];
  if (!ringTypes && otherCount > 0 && otherBytes > 0) {
    sectors.push({
      key: "", color: "var(--d6)", fraction: otherBytes / total,
      selected: groupPreview || (!!highlighted && inOthers(highlighted)),
      preview: (active: boolean) => setHover(active ? "others" : null),
      select: () => setSheet("map"),
    });
  }
  const stamp = view.savedAt ?? view.scanSummary?.completedAt ?? view.capturedAt;
  const summary = overview ? view.scanSummary : undefined;
  const allocation = summary?.allocated ?? total;
  const skipped = Number.isFinite(view.skipped) && Number.isFinite(view.links) ? view.skipped + view.links : null;
  const status = skipped === null ? "Coverage unavailable" : skipped ? `Partial scan　·　${count(skipped)} skipped` : "No entries skipped";
  function showInspector(opener: HTMLElement) {
    inspectorOpener.current = opener;
    setSheet("inspector");
  }
  function inspectFromMap(row: Row) {
    setSheet(null);
    setHover(null);
    let nextReveal = revealed;
    if (tinyAllocation(row.bytes, total)) {
      nextReveal = view.paging ? row.path : new Set(typeof revealed === "string" ? [revealed] : revealed).add(row.path);
    }
    if (view.paging) { onPage(0, row.path, nextReveal); return; }
    const visible = nextReveal === revealed ? sorted : allocationRows(view, nextReveal, picked, failures, ascending);
    onPage(Math.floor(visible.findIndex(item => item.path === row.path) / PAGE), row.path, nextReveal);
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
    onPage(next, view.paging ? undefined : sorted[next * PAGE]?.path);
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
  const detail = selected && (
    <>
      {selected.browse ? (
        <FolderFacts row={selected} parent={overview ? "listed storage" : folder}
          portion={total > 0 ? share(selected.bytes, total) : undefined} />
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
      className="primary"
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
    const showStatus = Boolean(skipped || failed || conflict);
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
      <tr key={row.path} className={(groupPreview ? inOthers(row) : highlighted?.path === row.path) ? "inspected" : undefined}
        onMouseEnter={() => setHover(row)} onMouseLeave={() => setHover(null)}
        onFocus={event => {
          if (!event.currentTarget.matches(":hover") || event.target.matches(":focus-visible")) {
            setHover(null);
            setFocus(row);
          }
        }} onBlur={() => setFocus(null)}
        onContextMenu={event => {
          event.preventDefault();
          onInspect(row.path);
          showInspector(event.currentTarget.querySelector<HTMLButtonElement>(".row-target")!);
        }}
        onClick={(event) => {
          if ((event.target as Element).closest("input, button")) return;
          onInspect(row.path);
          event.currentTarget.querySelector<HTMLButtonElement>(".row-target")?.focus({ preventScroll: true });
        }}
        onDoubleClick={(event) => {
          if ((event.target as Element).closest("input, .info-cell")) return;
          activate(event.currentTarget.querySelector<HTMLButtonElement>(".row-target")!);
        }}>
        <td colSpan={showStatus ? undefined : 2}>
          <div className="name-cell">
            {checkbox(row)}
            <button
              className="flat row-target"
              data-inspect-path={row.path}
              aria-label={(row.browse ? "Open folder " : "Details for ") + name}
              aria-current={current || undefined}
              aria-keyshortcuts={row.browse ? "Meta+ArrowDown" : undefined}
              aria-disabled={row.browse && browseDisabled || undefined}
              aria-description={row.path + (row.browse ? " — Double-click to open" : "")}
              onMouseEnter={event => {
                const button = event.currentTarget;
                const label = button.querySelector("span");
                button.title = label && label.scrollWidth > label.clientWidth ? row.path : "";
              }}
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
              <i style={{ background: color(row) }} />
              <span dir="auto">{name}</span>
            </button>
          </div>
          {!showStatus && <span className="sr-only">{status}</span>}
        </td>
        {showStatus && <td className={skipped || failed ? "status-cell warning" : "status-cell"}>
          <span className="row-status" title={status}>
            {(skipped > 0 || failed) && <Icon name="warning" size={14} />}
            <span>
              {skipped && !failed && !conflict
                ? <>{count(skipped)}<span className="skip-label"> skipped</span></> : status}
            </span>
          </span>
        </td>}
        <td className="bytes">
          {unavailable ? <span aria-label="Allocation unavailable">—</span> : size(row.bytes)}
        </td>
        <td className="share-cell">
          {!unavailable && total > 0 && (
            <div>
              <span>{share(row.bytes, total)}</span>
            </div>
          )}
        </td>
        <td className="info-cell">
          <div className="row-controls">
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
            {row.browse && <button className="flat row-enter" aria-label={"Browse " + name}
              disabled={browseDisabled} onClick={event => activate(event.currentTarget)}>›</button>}
          </div>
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
      {!view.app && <Ring
        previewing={!coverageOpen && !types && !!preview}
        sectors={ringTypes?.label ? [] : coverageOpen ? sectors.map(({ key, color, fraction }) => ({ key, color, fraction })) : sectors}
        caption={<><bdi>{overview ? disk : folder}</bdi>　 /　 {ringTypes ? "File types" : !overview || summary?.allocated != null ? "Measured storage" : "Listed allocation"}</>}
      />}
      {coverageOpen && <Coverage view={view} name={overview ? disk : folder}
        allocation={allocation} count={rowCount} skipped={skipped} stamp={stamp} onSettings={onSettings} />}
      <div className={view.app ? "contents" : "pane allocation-pane"} aria-hidden={coverageOpen || undefined}>
      {view.app ? <>
        <header className="results-heading">
          <h1 id="result-heading" tabIndex={-1} dir="auto">{folder.replace(/\.app$/i, "")}</h1>
          <div className="result-tools">{coverage}</div>
        </header>
        {view.bundlePresent && <div className="result-context">
          <button className="location-path location-target" disabled={busy} onClick={() => onReveal(view.folder)}
            title={view.folder} aria-label="Show current location in Finder" aria-describedby="result-location">
            <Icon name="external" size={15} />
            <span id="result-location" dir="auto">{view.folder}</span>
          </button>
        </div>}
      </> : onBackToTypes && <button className="tertiary type-return" disabled={browseDisabled} onClick={onBackToTypes}>
        Back to File Types
      </button>}
      {types && !view.app ? (
        <>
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
          <div className="allocation-title">
            <p className="kicker"><bdi title={overview ? disk : up}>{overview ? disk : upName}</bdi>　 /　 {overview
              ? summary?.allocated != null ? "Measured" : "Listed allocation"
              : count(rowCount) + (rowCount === 1 ? " item" : " items")}</p>
            <h1 id="result-heading" tabIndex={-1} dir="auto" title={overview ? undefined : view.folder}>
              {overview ? size(allocation) : folder}
            </h1>
            <p>{overview ? summary?.examined != null ? count(summary.examined) + " entries examined" : count(rowCount) + " locations listed"
              : size(total) + " measured"}</p>
            <button className="flat sort" aria-label="Sort by allocated size" title={ascending ? "Smallest first" : "Largest first"}
              aria-pressed={ascending} onClick={onSort}>{ascending ? "↑" : "↓"}</button>
          </div>
          <div className="table-layout" ref={list}>
            <div className="table-scroll">
              <table data-files-only={!rows.some(row => row.browse) || undefined}>
                <colgroup>
                  <col /><col className="status-col" /><col className="bytes-col" />
                  <col className="share-col" /><col className="info-col" />
                </colgroup>
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col" className="status-heading">Status</th>
                    <th
                      scope="col"
                      className="size-heading"
                      aria-sort={ascending ? "ascending" : "descending"}
                    >
                      Size
                    </th>
                    <th scope="col" className="share-cell">Share<span className="sr-only"> of listed allocation</span></th>
                    <th scope="col" className="info-cell"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(resultRow)}
                  {visiblePage ===
                    Math.max(0, Math.ceil(visibleCount / PAGE) - 1) &&
                    omitted.map((path) => (
                      <tr key={path}>
                        <td>
                          <div className="name-cell">
                            <Icon name="warning" />
                            <span title={path}>{basename(path)}</span>
                          </div>
                        </td>
                        <td className="status-cell warning" title="Skipped · not counted"><span className="row-status"><span>Skipped</span></span></td>
                        <td className="bytes">—</td>
                        <td className="share-cell" />
                        <td />
                      </tr>
                    ))}
                </tbody>
              </table>
              {!sorted.length && (
                <p className="empty">
                  {rowCount > 0 ? "Open Other Items to review these allocations." : partial
                    ? "No readable items to show at this level."
                    : "No items to review here."}
                </p>
              )}
              <Pages
                page={visiblePage}
                total={visibleCount}
                onPage={showPage}
              />
            </div>
          </div>
        </>
      )}
      {!view.app && <div className="allocation-note">
        {!types && groupPreview && <p className="share">
          Chart group · {share(otherBytes, total)} combined
        </p>}
        {!types && highlighted && total > 0 && <p className="share" title={highlighted.path}>
          <bdi>{highlighted.name}</bdi> · {share(highlighted.bytes, total)} of {overview ? "listed storage" : "this folder"}.
        </p>}
        {stamp && <small>{view.savedAt ? "Saved scan" : "Scanned"}　·　{scanDate(stamp)}</small>}
        {!types && otherCount > 0 && <button className="tertiary other-toggle" onClick={() => setSheet("map")}
          onMouseEnter={() => setHover("others")} onMouseLeave={() => setHover(null)}
          onFocus={() => setFocus("others")} onBlur={() => setFocus(null)}>
          {groupedLabel}{groupedRow && " · " + share(otherBytes, total) + " combined"}
        </button>}
      </div>}
      </div>
      {!view.app && !coverageOpen && <footer className="status-bar">
        <span>{!overview
          ? <>{count(rowCount)} {rowCount === 1 ? "item" : "items"}　·　{size(total)} measured</>
          : view.volume && view.volume.total > 0
            ? <>{size(view.volume.used)} used　·　{size(view.volume.available)} available<span className="capacity">　·　{size(view.volume.total)} capacity</span></>
            : "Capacity unavailable"}</span>
        <div><span className={skipped === 0 ? undefined : "warning"}>{status}</span>
          <button className="tertiary coverage-link" disabled={busy} onClick={event => onCoverage(event.currentTarget)}>
            View coverage <span aria-hidden="true">›</span>
          </button>
        </div>
      </footer>}
      {view.app && sheet === "coverage" && (
        <Sheet
          title="Scan coverage"
          className="coverage-sheet"
          action={view.bundlePresent && (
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
        <Sheet className="other-sheet" title={groupedLabel} onClose={() => setSheet(null)}>
          <p>Items under 0.1% share one chart segment{leading.length === 6 && " with any items beyond the first six"}.
            Choose an item to show it in the list.</p>
          <OtherItems view={view} remainder={positive.slice(leading.length)} total={total} others={otherCount} onInspect={inspectFromMap} />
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
            {categories.map((category, index) => (
              <li className="type-category" key={category.label}>
                <button type="button" className="type-category-button"
                  id={"file-type-" + category.label}
                  disabled={busy} onClick={() => showCategory(category)}>
                  <span className="item-text">
                    <b><i style={{ background: category.bytes > 0 ? `var(--d${index % 7})` : "transparent" }} />{displayLabel(category.label)}</b>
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
