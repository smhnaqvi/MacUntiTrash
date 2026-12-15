import { useMemo, useRef, useState } from "react";
import {
  ROWS_PER_PAGE as PAGE,
  elapsedTime,
  size,
  skippedInRow,
} from "./model";
import type { FileTypeCategory, FileTypesPosition, Row, View, VolumeStats } from "./model";
import { enterRows, useMotion } from "./motion";
import Icon from "./Icon";
import Sheet from "./Sheet";
import { StartupVolume, LocationProgress } from "./StorageBars";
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
  onLibrary: () => void;
  onReveal: (path: string) => void;
  types: FileTypesPosition | null;
  onTypes: (position: FileTypesPosition | null) => void;
  onTypeParent: (path: string) => void;
  onBackToTypes?: () => void;
  page: number;
  onPage: (page: number) => void;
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
  rows,
  onInspect,
}: {
  rows: Row[];
  onInspect: (row: Row) => void;
}) {
  // Native results are largest first. Keep each color tied to its path when the table sorts.
  const positive = rows.filter((row) => row.bytes > 0);
  const leading = positive.slice(0, 6);
  const remainder = positive.slice(6);
  const otherBytes = remainder.reduce((sum, row) => sum + row.bytes, 0);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  if (!leading.length) return <p>No measured allocations to display.</p>;
  const items = leading.map((row, i) => ({
    label: row.name,
    bytes: row.bytes,
    path: row.path,
    color: (i % 4) + 1,
    activate: () => onInspect(row),
  }));
  if (remainder.length)
    items.push({
      label: count(remainder.length) + " other items",
      bytes: otherBytes,
      path: "",
      color: 4,
      activate: () => setMore(true),
    });
  return (
    <section className="allocation" aria-label="Allocation map">
      <h2>Allocation map</h2>
      <div className="segments">
        {items.map((item) => (
          <button
            key={item.path}
            title={item.label + " · " + size(item.bytes)}
            aria-label={"Inspect " + item.label + ", " + size(item.bytes)}
            style={{
              flexGrow: item.bytes,
              background: `var(--bar${item.color})`,
            }}
            onClick={item.activate}
          />
        ))}
      </div>
      <div className="legend">
        {items.map((item) => (
          <button key={item.path} onClick={item.activate}>
            <i style={{ background: `var(--bar${item.color})` }} />
            <span dir="auto">
              {item.label} · {size(item.bytes)}
            </span>
          </button>
        ))}
      </div>
      {more && (
        <div className="other-items">
          <h2>Other items</h2>
          {remainder.slice(page * PAGE, (page + 1) * PAGE).map((row) => (
            <button
              className="map-row"
              key={row.path}
              onClick={() => {
                setMore(false);
                onInspect(row);
              }}
            >
              {row.name} · {size(row.bytes)}
            </button>
          ))}
          <Pages page={page} total={remainder.length} onPage={setPage} />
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
      ascending ? [...view.rows].sort((a, b) => a.bytes - b.bytes) : view.rows,
    [view.rows, ascending],
  );
  const visiblePage = Math.min(
    page,
    Math.max(0, Math.ceil(sorted.length / PAGE) - 1),
  );
  const rows = sorted.slice(visiblePage * PAGE, (visiblePage + 1) * PAGE);
  const selected = view.rows.find((row) => row.path === inspected) ?? rows[0];
  const total = view.rows.reduce((sum, row) => sum + row.bytes, 0);
  const overview = view.root === "/" && view.folder === "/";
  const folder = basename(view.folder);
  const omitted = [...new Set(view.omitted)].filter(
    (path) =>
      parent(path) === view.folder &&
      !view.rows.some((row) => row.path === path),
  );
  const partial = view.skipped > 0 || view.links > 0;
  const hasMap =
    !types && !view.app &&
    !overview &&
    (view.folder === view.root || view.rows.some((row) => row.browse));
  function showInspector(opener: HTMLElement) {
    inspectorOpener.current = opener;
    setSheet("inspector");
  }
  function inspectFromMap(row: Row) {
    setSheet(null);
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
          <Icon name={rowIcon(row)} size={19} />
          <span className="row-copy">
            <strong>
              {row.path === view.root
                ? "App bundle"
                : row.path.slice((view.library?.length ?? 0) + 1)}
            </strong>
            <small>
              {row.path === view.root ? row.path : row.category} ·{" "}
              {size(row.bytes)} allocated
            </small>
          </span>
        </button>
      </div>
    );
  }
  const coverage = (
    <button
      className="coverage-label flat"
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
      {size(total)} allocated in readable items {partial && coverage}
    </div>
  );
  const map = <AllocationMap rows={view.rows} onInspect={inspectFromMap} />;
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
  const openFolder = selected?.browse && (
    <button
      className="primary"
      disabled={browseDisabled}
      onClick={() => {
        setSheet(null);
        onBrowse(selected.path);
      }}
    >
      Open Folder
    </button>
  );
  return (
    <section
      className={
        "results " +
        (view.app ? "app-results" : overview ? "overview" : "folder-results")
      }
    >
      {!view.app && !overview && (
        <header className="breadcrumbs">
          {view.folder !== view.root && (
            <button
              aria-label={"Up to " + basename(parent(view.folder))}
              onClick={() => onBrowse(parent(view.folder))}
            >
              ‹ {basename(parent(view.folder))}
            </button>
          )}
          <span title={view.folder}>
            {view.folder === view.root
              ? view.folder.split("/").filter(Boolean).slice(-3).join("  /  ")
              : folder}
          </span>
          {hasMap && (
            <button className="map-toggle" onClick={() => setSheet("map")}>
              Allocation map
            </button>
          )}
          <button onClick={() => setSheet("coverage")}>Scan Coverage</button>
        </header>
      )}
      <h1 id="result-heading" tabIndex={-1} dir="auto">
        {overview
          ? "Storage overview"
          : view.app
            ? folder.replace(/\.app$/i, "")
            : folder}
      </h1>
      {(!view.app || view.bundlePresent) && (
        <button
          className="location-path location-target"
          disabled={busy}
          onClick={() => onReveal(view.folder)}
          title={view.folder}
          aria-label="Show current location in Finder"
        >
          <Icon name="external" size={15} />
          <span dir="auto">{overview ? "Startup disk" : view.folder}</span>
        </button>
      )}
      {!view.app && (
        <div className="result-view-switch">
          {backFolder && !onBackToTypes && (
            <button disabled={browseDisabled} aria-label={"Back to " + basename(backFolder)} onClick={onBack}>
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
          <p>The app bundle is separate from possible related Library items.</p>
          {view.rows.filter((row) => row.path === view.root).map(appRow)}
          <div className="library-choice">
            <strong>
              {view.library
                ? "Possible related items · " + view.library
                : "No Library folder selected."}
            </strong>
            {view.bundlePresent && (
              <button
                className={!view.library ? "primary" : ""}
                onClick={onLibrary}
              >
                Choose Library…
              </button>
            )}
          </div>
          {view.library && (
            <p>An exact match for {view.app} is not a safety guarantee.</p>
          )}
          {rows.filter((row) => row.path !== view.root).map(appRow)}
          {view.library && view.rows.every((row) => row.path === view.root) && (
            <p>No related items found in the accessible locations checked.</p>
          )}
          {view.note && <p>{view.note}</p>}
          <button className="app-coverage" onClick={() => setSheet("coverage")}>
            {partial
              ? "Partial scan · " +
                count(view.skipped + view.links) +
                " skipped"
              : "Scan Coverage"}
          </button>
        </>
      ) : overview ? (
        <>
          <p className="scan-summary">
            Scan complete · Startup disk · Read-only
            {view.scanSummary &&
              " · " + elapsedTime(view.scanSummary.seconds) + " elapsed"}
          </p>
          <StartupVolume volume={view.volume} />
          {view.scanSummary?.locations != null && (
            <LocationProgress
              handled={view.scanSummary.locations}
              total={view.scanSummary.locations}
            />
          )}
          {view.scanSummary?.allocated != null && (
            <div>
              <h2>
                {size(view.scanSummary.allocated)} allocated in measured files
              </h2>
              <small>
                Hard links count once. APFS clones can share blocks.
              </small>
            </div>
          )}
          <div className="overview-total">
            <h2>
              {view.scanSummary
                ? count(view.scanSummary.examined) + " entries examined"
                : count(view.rows.length) + " locations listed"}
            </h2>
            {coverage}
          </div>
          {rows.map((row) => (
            <button
              key={row.path}
              className="overview-item"
              data-inspect-path={row.path}
              onClick={(event) => {
                onInspect(row.path);
                showInspector(event.currentTarget);
              }}
            >
              <Icon name={rowIcon(row)} size={19} />
              <span className="row-copy">
                <strong>{row.name}</strong>
                <small>
                  {skippedInRow(row) > 0 && !row.bytes
                    ? "Unavailable · not counted"
                    : size(row.bytes) + " allocated"}
                  {skippedInRow(row) > 0 && " · Partial scan"}
                </small>
              </span>
              <Icon name="right" size={15} />
            </button>
          ))}
          {omitted.map((path) => (
            <div key={path} className="app-item">
              <Icon name="warning" />
              <span className="row-copy">
                <strong>{basename(path)}</strong>
                <small>Skipped · not counted</small>
              </span>
            </div>
          ))}
          <Pages page={visiblePage} total={sorted.length} onPage={showPage} />
          <p>{view.note}</p>
        </>
      ) : (
        <>
          <div className="full-measurement">
            {hasMap || partial ? (
              measurement
            ) : (
              <span>
                Files in {folder}{" "}
                <small>Inspect a row or check a file for review.</small>
              </span>
            )}
          </div>
          {hasMap && <div className="full-map">{map}</div>}
          <div
            className={selected ? "table-layout" : "table-layout empty-layout"}
            ref={list}
          >
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{hasMap ? "Name" : "File name"}</th>
                    <th scope="col">Status</th>
                    <th
                      scope="col"
                      aria-sort={ascending ? "ascending" : "descending"}
                    >
                      <button className="sort flat" onClick={onSort}>
                        {ascending ? "Size: smallest first" : "Allocated size"}
                        <span className={ascending ? "ascending" : ""}>
                          <Icon name="down" size={13} />
                        </span>
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.path}
                      className={selected?.path === row.path ? "inspected" : ""}
                    >
                      <td>
                        <div className="name-cell">
                          {checkbox(row)}
                          <button
                            className="flat row-target"
                            data-inspect-path={row.path}
                            aria-label={"Inspect " + row.name}
                            aria-current={
                              selected?.path === row.path || undefined
                            }
                            onClick={(event) => {
                              onInspect(row.path);
                              if (
                                window.matchMedia("(max-width: 800px)").matches
                              )
                                showInspector(event.currentTarget);
                            }}
                          >
                            <Icon name={rowIcon(row)} />
                            <span dir="auto">{row.name}</span>
                          </button>
                        </div>
                      </td>
                      <td>
                        {skippedInRow(row) > 0
                          ? "Partial · " + count(skippedInRow(row)) + " skipped"
                          : row.category +
                            (row.selectable ? "" : " · inspect only")}
                        {overlap(row.path) && (
                          <small>{overlap(row.path)}</small>
                        )}
                        {failures.has(row.path) && (
                          <small className="warning">Last move failed</small>
                        )}
                      </td>
                      <td className="bytes">
                        {skippedInRow(row) > 0 && !row.bytes
                          ? "—"
                          : size(row.bytes)}
                      </td>
                    </tr>
                  ))}
                  {visiblePage ===
                    Math.max(0, Math.ceil(sorted.length / PAGE) - 1) &&
                    omitted.map((path) => (
                      <tr key={path}>
                        <td>
                          <div className="name-cell">
                            <Icon name="warning" />
                            {basename(path)}
                          </div>
                        </td>
                        <td className="warning">Skipped · not counted</td>
                        <td className="bytes">—</td>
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
                total={sorted.length}
                onPage={showPage}
              />
            </div>
            {selected && (
              <aside className="inspector">
                {selected.browse ? (
                  <>
                    <FolderHeading row={selected} />
                    <FolderFacts row={selected} />
                  </>
                ) : (
                  <>
                    <Icon name={rowIcon(selected)} size={24} />
                    <h2 dir="auto">{selected.name}</h2>
                    <p className="path">{selected.path}</p>
                    <hr />
                    <strong>{measured(selected)}</strong>
                  </>
                )}
                <small>
                  {selected.category}
                  {!selected.selectable && " · inspect only"}
                </small>
                {openFolder || (
                  <button
                    onClick={(event) => showInspector(event.currentTarget)}
                  >
                    View File Details
                  </button>
                )}
                {reveal}
              </aside>
            )}
          </div>
          {selected && (
            <div className="inspector-disclosure">
              <Icon name={rowIcon(selected)} />
              <span>
                {selected.name} · {selected.category} ·{" "}
                {skippedInRow(selected) > 0 && !selected.bytes
                  ? "Unmeasured"
                  : size(selected.bytes)}
              </span>
              <button onClick={(event) => showInspector(event.currentTarget)}>
                Show Inspector
              </button>
            </div>
          )}
          <div className="compact-measurement">{measurement}</div>
          {view.note && <p>{view.note}</p>}
        </>
      )}
      {sheet === "coverage" && (
        <Sheet
          title="Scan coverage"
          closeLabel="Back to Results"
          onClose={() => setSheet(null)}
        >
          <p className="path">{view.folder}</p>
          <strong>
            {size(total)} allocated across {count(view.rows.length)} listed
            items
          </strong>
          <p>
            Separate items may share blocks. {count(view.skipped)} inaccessible,
            unsupported or out-of-scope entries. {count(view.links)} symbolic
            links skipped.
          </p>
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
          {(!view.app || view.bundlePresent) && (
            <button
              onClick={() => {
                setSheet(null);
                onRefresh();
              }}
            >
              Scan again
            </button>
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
          action={
            <>
              {reveal}
              {openFolder}
            </>
          }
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
                <div className="item-text">
                  <b dir="auto">{basename(item.path)}</b>
                  <span className="type-path" dir="ltr" title={item.path}>{item.path}</span>
                </div>
                <span className="item-bytes">{size(item.bytes)}</span>
                <div className="type-actions">
                  <button className="result-control" disabled={busy} onClick={() => onReveal(item.path)}
                    aria-label={"Show " + item.path + " in Finder"}><Icon name="external" size={15} /> Show in Finder</button>
                  <button className="result-control" data-type-item={item.path} disabled={busy} onClick={() => onTypeParent(item.path)}
                    aria-label={"Open containing folder for " + item.path}><Icon name="folder" size={15} /> Open folder</button>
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
                  <span className="type-meter" aria-hidden="true">
                    <span style={{ width: (total ? category.bytes / total * 100 : 0) + "%" }} />
                  </span>
                  <span className="item-bytes">{size(category.bytes)}</span>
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
