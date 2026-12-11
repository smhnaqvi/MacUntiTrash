import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Results from "./Results";
import Start, { sources } from "./Start";
import type { Source } from "./Start";
import Icon from "./Icon";
import Sheet from "./Sheet";
import ReviewDialog from "./ReviewDialog";
import { ROWS_PER_PAGE, size } from "./model";
import type { Receipt, Row, View } from "./model";

type Mode = "app" | "mac" | "folder" | "library" | "refresh" | "retry";
interface Position {
  page: number;
  inspected: string | null;
  scrollTop: number;
  tableScrollTop?: number;
  focusPath: string | null;
  reveal?: boolean;
  ascending?: boolean;
}

function TransferReceipt({
  receipt,
  busy,
  onRetry,
}: {
  receipt: Receipt;
  busy: boolean;
  onRetry: (path: string) => void;
}) {
  const failed = receipt.results.filter((item) => item.error);
  const moved = receipt.results.filter((item) => !item.error);
  const [recover, setRecover] = useState(false);
  return (
    <section className="receipt">
      <h1 id="receipt-heading" tabIndex={-1}>
        {receipt.count} {receipt.count === 1 ? "item" : "items"} moved to Trash
      </h1>
      {failed.length > 0 && (
        <p>
          {failed.filter((item) => item.inPlace).length} confirmed still in
          place · {failed.length} skipped
        </p>
      )}
      {!!moved.length && (
        <div className="receipt-row">
          <Icon name="trash" size={20} />
          <div className="row-copy">
            <strong className="success">Moved · {moved.length}</strong>
            {moved.map((item) => (
              <span className="path" key={item.path}>
                {item.path} · {size(item.bytes)} allocated
              </span>
            ))}
          </div>
          <button onClick={() => setRecover(true)}>Find in Trash</button>
        </div>
      )}
      {failed.map((item) => (
        <div className="receipt-row" key={item.path}>
          <Icon name="warning" size={20} />
          <div className="row-copy">
            <strong className="warning">
              {item.inPlace
                ? "Skipped · still in place"
                : "Move failed · check location"}
            </strong>
            <span className="path">{item.path}</span>
            <small>{item.error}</small>
          </div>
          <button
            className="primary"
            disabled={busy}
            onClick={() => onRetry(item.path)}
          >
            Recheck Item
          </button>
        </div>
      ))}
      <p>
        {size(receipt.bytes)} allocated in moved items. No space savings
        reported.
      </p>
      {recover && (
        <Sheet
          title="Find the moved items in Trash"
          closeLabel="Back to Receipt"
          onClose={() => setRecover(false)}
        >
          <p>
            Open Trash in Finder. Use Put Back if available. If Finder reports a
            same-name item, cancel to keep the existing file.
          </p>
          <ul className="sheet-list">
            {moved.map((item) => (
              <li className="path" key={item.path}>
                {item.path}
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </section>
  );
}

export default function App() {
  const [view, setView] = useState<View | null>(null);
  const [pickedRows, setPickedRows] = useState<Row[]>([]);
  const [bytes, setBytes] = useState(0);
  const [phase, setPhase] = useState("");
  const [scanFolder, setScanFolder] = useState("");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [page, setPage] = useState(0);
  const [inspected, setInspected] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);
  const [sidebar, setSidebar] = useState(false);
  const [home, setHome] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [ascending, setAscending] = useState(false);
  const [scanSource, setScanSource] = useState<Source>("start");
  const [stopping, setStopping] = useState(false);
  const review = useRef<HTMLButtonElement>(null);
  const returnToReview = useRef(false);
  const request = useRef("");
  const serial = useRef(0);
  const inFlight = useRef(false);
  const folderRequest = useRef<number | null>(null);
  const [loadingFolder, setLoadingFolder] = useState(false);
  const [showFolderStatus, setShowFolderStatus] = useState(false);
  useEffect(() => {
    if (!loadingFolder) {
      setShowFolderStatus(false);
      return;
    }
    const timer = window.setTimeout(() => setShowFolderStatus(true), 150);
    return () => window.clearTimeout(timer);
  }, [loadingFolder]);
  const history = useRef(new Map<string, Position>());
  const restore = useRef<Position | "receipt" | null>(null);
  const picked = useMemo(
    () => new Set(pickedRows.map((row) => row.path)),
    [pickedRows],
  );
  const failures = useMemo(
    () =>
      new Map(
        receipt?.results.flatMap((item) =>
          item.error ? [[item.path, item.error] as const] : [],
        ) ?? [],
      ),
    [receipt],
  );
  const busy = Boolean(phase);
  const scanning = phase === "Scanning" || phase === "Preparing scan";
  const source: Source = scanning
    ? scanSource
    : home || !view
      ? "start"
      : view.app
        ? "app"
        : view.root === "/"
          ? "mac"
          : "folder";

  useEffect(() => {
    const listener = listen<string>("scan-started", (event) => {
      if (request.current === event.payload) setPhase("Scanning");
    });
    const folders = listen<{ request: string; path: string }>(
      "scan-folder",
      ({ payload }) => {
        if (request.current === payload.request) setScanFolder(payload.path);
      },
    );
    return () => {
      void listener.then((dispose) => dispose());
      void folders.then((dispose) => dispose());
    };
  }, []);
  useLayoutEffect(() => {
    if (!confirm && returnToReview.current) {
      returnToReview.current = false;
      review.current?.focus();
    }
  }, [confirm]);
  useLayoutEffect(() => {
    if (!view || !main.current) return;
    const position = restore.current;
    restore.current = null;
    const row =
      position && position !== "receipt" && position.focusPath
        ? main.current.querySelector<HTMLElement>(
            '[data-inspect-path="' + CSS.escape(position.focusPath) + '"]',
          )
        : null;
    const focus =
      row ??
      document.getElementById(
        position === "receipt" ? "receipt-heading" : "result-heading",
      );
    focus?.focus({ preventScroll: true });
    main.current.scrollTop =
      position && position !== "receipt" ? position.scrollTop : 0;
    const table = main.current.querySelector(".table-scroll");
    if (table)
      table.scrollTop =
        position && position !== "receipt" ? (position.tableScrollTop ?? 0) : 0;
    if (position && position !== "receipt" && position.reveal) {
      focus?.scrollIntoView({ block: "nearest" });
    }
  }, [view]);

  async function act(label: string, operation: () => Promise<void>) {
    if (inFlight.current) return;
    cancelFolder();
    inFlight.current = true;
    setPhase(label);
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setMessage(String(error));
    } finally {
      inFlight.current = false;
      request.current = "";
      setStopping(false);
      setScanFolder("");
      setPhase("");
    }
  }

  function cancelFolder() {
    const id = folderRequest.current;
    if (id === null || inFlight.current) return;
    folderRequest.current = null;
    setLoadingFolder(false);
    // The generation check below also discards a completion already in transit.
    void invoke("stop_scan", { request: String(id) }).catch(() => {});
  }

  async function browse(path: string) {
    if (!view || inFlight.current) return;
    cancelFolder();
    const id = ++serial.current;
    folderRequest.current = id;
    setLoadingFolder(true);
    setMessage("");
    const current: Position = {
      page,
      inspected: inspected ?? view?.rows[0]?.path ?? null,
      ascending,
      scrollTop: main.current?.scrollTop ?? 0,
      tableScrollTop:
        main.current?.querySelector(".table-scroll")?.scrollTop ?? 0,
      focusPath: view?.rows.some((row) => row.path === path)
        ? path!
        : inspected,
    };
    const args = { path, session: view.session, request: id };
    try {
      await invoke("prepare_folder", args);
      if (folderRequest.current !== id) return;
      // Activation switches the native session. Serialize this short commit with file actions.
      inFlight.current = true;
      setPhase("Opening folder");
      const next = await invoke<View>("activate_folder", {
        ...args,
        preserve: [...picked],
      });
      history.current.set(view.folder, current);
      const saved = history.current.get(next.folder);
      restore.current = saved ?? null;
      setAscending(saved?.ascending ?? false);
      setPage(saved?.page ?? 0);
      setInspected(saved?.inspected ?? null);
      setView(next);
    } catch (error) {
      if (folderRequest.current === id) setMessage(String(error));
    } finally {
      if (folderRequest.current === id) {
        folderRequest.current = null;
        setLoadingFolder(false);
        inFlight.current = false;
        setPhase("");
      }
    }
  }

  function scan(mode: Mode, path?: string) {
    if (inFlight.current) return;
    cancelFolder();
    setScanSource(
      mode === "app" || mode === "library"
        ? "app"
        : mode === "mac"
          ? "mac"
          : mode === "folder"
            ? "folder"
            : view?.app
              ? "app"
              : view?.root === "/"
                ? "mac"
                : "folder",
    );
    void act(
      mode === "mac" || mode === "refresh" || mode === "retry"
        ? "Preparing scan"
        : "Choosing",
      async () => {
        request.current = String(++serial.current);
        const next = await invoke<View | null>("run_scan", {
          mode,
          path: path ?? null,
          request: request.current,
          session: view?.session ?? 0,
          preserve:
            mode === "retry" ? [...picked].filter((p) => p !== path) : null,
        });
        if (!next) return;
        setHome(false);
        setShowReceipt(false);
        if (mode === "refresh" && view && view.folder !== view.root) {
          for (const folder of history.current.keys()) {
            if (folder === view.folder || folder.startsWith(view.folder + "/"))
              history.current.delete(folder);
          }
        } else history.current.clear();
        setPickedRows(
          mode === "retry" ? pickedRows.filter((row) => row.path !== path) : [],
        );
        setBytes(next.selectedBytes ?? 0);
        if (mode !== "retry") setReceipt(null);
        let saved: Position | undefined;
        if (mode === "retry" && path) {
          const index = next.rows.findIndex((row) => row.path === path);
          if (index >= 0) {
            saved = {
              page: Math.floor(index / ROWS_PER_PAGE),
              inspected: path,
              scrollTop: 0,
              focusPath: path,
              reveal: true,
            };
          } else {
            setMessage(
              "This item was not found in the new scan. Check the original location in Finder.",
            );
          }
        }
        restore.current = saved ?? null;
        setAscending(saved?.ascending ?? false);
        setPage(saved?.page ?? 0);
        setInspected(saved?.inspected ?? null);
        setView(next);
      },
    );
  }

  function select(rows: Row[]) {
    void act("", async () => {
      const total = await invoke<number>("selection_bytes", {
        session: view?.session,
        paths: rows.map((row) => row.path),
      });
      setPickedRows(rows);
      setBytes(total);
    });
  }
  function toggle(row: Row) {
    select(
      picked.has(row.path)
        ? pickedRows.filter((other) => other.path !== row.path)
        : [...pickedRows, row],
    );
  }
  function closeReview() {
    returnToReview.current = true;
    setConfirm(false);
  }
  function move() {
    cancelFolder();
    setConfirm(false);
    void act("Moving to Trash", async () => {
      const result = await invoke<{ receipt: Receipt; view: View }>(
        "trash_paths",
        { session: view?.session, paths: [...picked] },
      );
      restore.current = "receipt";
      history.current.clear();
      setReceipt(result.receipt);
      setShowReceipt(true);
      setAscending(false);
      setView(result.view);
      setPickedRows([]);
      setBytes(0);
      setPage(0);
      setInspected(null);
    });
  }
  async function stop() {
    try {
      setStopping(true);
      await invoke("stop_scan", { request: request.current });
    } catch (error) {
      setStopping(false);
      setMessage(String(error));
    }
  }
  function choose(id: Source) {
    if (inFlight.current) return;
    cancelFolder();
    setSidebar(false);
    if (id === "start") {
      setHome(true);
      setMessage("");
      requestAnimationFrame(() =>
        document.getElementById("scan-title")?.focus(),
      );
    } else scan(id);
  }
  const navigation = sources.map((item) => (
    <button
      key={item.id}
      className="source-button"
      aria-current={source === item.id ? "page" : undefined}
      disabled={busy}
      onClick={() => choose(item.id)}
    >
      <Icon name={item.icon} size={18} />
      {item.name}
    </button>
  ));
  const showingResults = view && !home && !scanning && !showReceipt;
  return (
    <>
      <div className={isTauri() ? "shell native" : "shell"}>
        <header className="toolbar">
          <button
            className="sidebar-toggle"
            onClick={() => setSidebar(true)}
            disabled={busy}
          >
            <Icon name="menu" size={15} />
            Sidebar
          </button>
          <strong>SpaceGlance</strong>
        </header>
        <nav className="sources" aria-label="Sources">
          {navigation}
        </nav>
        <div
          className={
            showingResults && !view.app && view.folder !== "/"
              ? "main-column folder-column"
              : "main-column"
          }
        >
          <main className="workspace" ref={main}>
            {scanning ? (
              <section className="scan-screen">
                <h1 role="status">
                  {stopping
                    ? "Canceling scan…"
                    : scanFolder
                      ? scanSource === "mac"
                        ? "Scanning Mac…"
                        : scanSource === "app"
                          ? "Reviewing app…"
                          : "Scanning folder…"
                      : "Starting scan…"}
                </h1>
                <p>
                  {scanSource === "mac"
                    ? "Startup disk · Read-only"
                    : "Checking accessible locations"}
                </p>
                <div className="path">
                  {scanFolder
                    ? "Currently reading " + scanFolder
                    : "Reading storage…"}
                </div>
                <div
                  className="scan-track"
                  role="progressbar"
                  aria-label="Scan in progress"
                />
                <div className="scan-actions">
                  <small>No final totals yet.</small>
                  <button
                    onClick={stop}
                    disabled={phase !== "Scanning" || stopping}
                  >
                    Cancel
                  </button>
                </div>
              </section>
            ) : message === "Scan stopped." && (!view || home) ? (
              <section className="scan-screen">
                <h1>Scan canceled</h1>
                <p>No new results. Nothing was moved.</p>
                <div className="scan-actions">
                  <small>Start a new scan when ready.</small>
                  <button
                    className="primary"
                    onClick={() => choose(scanSource)}
                  >
                    Scan Again
                  </button>
                </div>
              </section>
            ) : !view || home ? (
              <>
                <Start busy={busy} onChoose={choose} />
                {view && (
                  <button onClick={() => setHome(false)}>
                    Return to {showReceipt ? "receipt" : "results"}
                  </button>
                )}
              </>
            ) : showReceipt && receipt ? (
              <>
                <TransferReceipt
                  receipt={receipt}
                  busy={busy}
                  onRetry={(path) => scan("retry", path)}
                />
                <button
                  onClick={() => {
                    setShowReceipt(false);
                    requestAnimationFrame(() =>
                      document.getElementById("result-heading")?.focus(),
                    );
                  }}
                >
                  Back to Results
                </button>
              </>
            ) : (
              <>
                {receipt && (
                  <button
                    onClick={() => {
                      if (inFlight.current) return;
                      cancelFolder();
                      setShowReceipt(true);
                      requestAnimationFrame(() =>
                        document.getElementById("receipt-heading")?.focus(),
                      );
                    }}
                  >
                    View transfer receipt
                  </button>
                )}
                <Results
                  key={view.session}
                  view={view}
                  ascending={ascending}
                  onSort={() => {
                    const path = inspected ?? view.rows[0]?.path;
                    setInspected(path ?? null);
                    const ordered = ascending
                      ? view.rows
                      : [...view.rows].sort((a, b) => a.bytes - b.bytes);
                    setPage(
                      Math.floor(
                        Math.max(
                          0,
                          ordered.findIndex((row) => row.path === path),
                        ) / ROWS_PER_PAGE,
                      ),
                    );
                    setAscending(!ascending);
                  }}
                  busy={busy || loadingFolder}
                  picked={picked}
                  onToggle={toggle}
                  onBrowse={(path) => void browse(path)}
                  onRefresh={() => scan("refresh")}
                  onLibrary={() => scan("library")}
                  onReveal={(row) =>
                    void act("Opening Finder", () =>
                      invoke("reveal_in_finder", {
                        session: view.session,
                        path: row.path,
                      }),
                    )
                  }
                  page={page}
                  onPage={setPage}
                  inspected={inspected}
                  onInspect={setInspected}
                  failures={failures}
                />
              </>
            )}
          </main>
          {message && !(message === "Scan stopped." && (!view || home)) && (
            <div className="notice" role="alert">
              {message === "Scan stopped." && view
                ? "Scan stopped. Your previous results and selection are still here."
                : message}
            </div>
          )}
          {loadingFolder && showFolderStatus && (
            <div className="notice" role="status">
              Loading folder…{" "}
              <button disabled={busy} onClick={cancelFolder}>
                Cancel
              </button>
            </div>
          )}
          {busy && !scanning && !loadingFolder && (
            <div className="notice" role="status">
              {phase}…
            </div>
          )}
          {showingResults && view.root !== "/" && (
            <footer className="selection-bar" aria-label="Trash selection">
              <div
                className="selection-summary"
                aria-live="polite"
                aria-atomic="true"
              >
                <strong>
                  {picked.size
                    ? picked.size +
                      (picked.size === 1 ? " item checked" : " items checked")
                    : "No items checked"}
                </strong>
                {picked.size > 0 && (
                  <>
                    <span> · {size(bytes)} allocated</span>
                    <small className="reclaim-note">
                      Moving to Trash does not free disk space immediately.
                    </small>
                  </>
                )}
              </div>
              <div className="selection-actions">
                {picked.size > 0 && (
                  <button
                    className="quiet"
                    disabled={busy || loadingFolder || !picked.size}
                    onClick={() => select([])}
                  >
                    Clear
                  </button>
                )}
                <button
                  ref={review}
                  className="primary"
                  disabled={busy || loadingFolder || !picked.size}
                  onClick={() => {
                    if (!inFlight.current) setConfirm(true);
                  }}
                >
                  Review Selection
                </button>
              </div>
            </footer>
          )}
        </div>
      </div>
      {sidebar && (
        <Sheet
          title="Go to a source"
          closeLabel="Close"
          onClose={() => setSidebar(false)}
        >
          <nav aria-label="Choose a source">{navigation}</nav>
        </Sheet>
      )}
      {confirm && (
        <ReviewDialog
          rows={pickedRows}
          bytes={bytes}
          onCancel={closeReview}
          onMove={move}
        />
      )}
    </>
  );
}
