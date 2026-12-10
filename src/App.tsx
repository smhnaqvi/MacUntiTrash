import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Results from "./Results";
import Start from "./Start";
import ReviewDialog from "./ReviewDialog";
import { ROWS_PER_PAGE, size } from "./model";
import type { Receipt, Row, View } from "./model";

type Mode = "app" | "mac" | "folder" | "library" | "browse" | "refresh" | "retry";
interface Position {
  page: number;
  inspected: string | null;
  scrollTop: number;
  focusPath: string | null;
  reveal?: boolean;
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
  const allInPlace = failed.every((item) => item.inPlace);
  return (
    <section className="receipt" aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" tabIndex={-1}>
        Moved {receipt.count} {receipt.count === 1 ? "item" : "items"} to Trash.{" "}
        {failed.length > 0 &&
          (allInPlace
            ? (failed.length === 1
                ? "1 item is"
                : failed.length + " items are") + " still in place."
            : failed.length +
              (failed.length === 1
                ? " move needs review."
                : " moves need review."))}
      </h2>
      <p>
        {size(receipt.bytes)} moved. Free space usually changes after Trash is
        emptied.
      </p>
      {failed.length > 0 && (
        <>
          <ul>
            {failed.map((item) => (
              <li key={item.path}>
                <strong>
                  {item.inPlace ? "Still in place" : "Move failed"}
                </strong>{" "}
                · {item.error}
                <div className="path">{item.path}</div>
                <button disabled={busy} onClick={() => onRetry(item.path)}>
                  Review this item again
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <details>
        <summary>Transfer details and recovery</summary>
        <ul>
          {receipt.results
            .filter((item) => !item.error)
            .map((item) => (
              <li key={item.path}>
                <strong>Moved · {size(item.bytes)}</strong>
                <div className="path">{item.path}</div>
              </li>
            ))}
        </ul>
        <p>
          Open Trash in Finder. Use Put Back if available, or drag an item to an
          accessible folder.
        </p>
      </details>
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
  const shell = useRef<HTMLDivElement>(null);
  const review = useRef<HTMLButtonElement>(null);
  const returnToReview = useRef(false);
  const request = useRef("");
  const serial = useRef(0);
  const inFlight = useRef(false);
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
  const scanning = phase === "Scanning";

  useEffect(() => {
    const listener = listen<string>("scan-started", (event) => {
      if (request.current === event.payload) setPhase("Scanning");
    });
    const folders = listen<{ request: string; path: string }>("scan-folder", ({ payload }) => {
      if (request.current === payload.request) setScanFolder(payload.path);
    });
    return () => {
      void listener.then((dispose) => dispose());
      void folders.then((dispose) => dispose());
    };
  }, []);
  useLayoutEffect(() => {
    shell.current?.toggleAttribute("inert", confirm);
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
    if (position && position !== "receipt" && position.reveal) {
      focus?.scrollIntoView({ block: "nearest" });
    }
  }, [view]);

  async function act(label: string, operation: () => Promise<void>) {
    if (inFlight.current) return;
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
      setScanFolder("");
      setPhase("");
    }
  }

  function scan(mode: Mode, path?: string) {
    const browsing = mode === "browse";
    const current: Position = {
      page,
      inspected,
      scrollTop: main.current?.scrollTop ?? 0,
      focusPath: view?.rows.some((row) => row.path === path)
        ? path!
        : inspected,
    };
    void act(
      browsing || mode === "mac" || mode === "refresh" || mode === "retry"
        ? "Preparing scan"
        : "Choosing",
      async () => {
        request.current = String(++serial.current);
        const next = await invoke<View | null>("run_scan", {
          mode,
          path: path ?? null,
          request: request.current,
          session: view?.session ?? 0,
          preserve: browsing
            ? [...picked]
            : mode === "retry"
              ? [...picked].filter((p) => p !== path)
              : null,
        });
        if (!next) return;
        if (browsing && view) history.current.set(view.folder, current);
        else {
          history.current.clear();
          setPickedRows(
            mode === "retry"
              ? pickedRows.filter((row) => row.path !== path)
              : [],
          );
          setBytes(next.selectedBytes ?? 0);
          if (mode !== "retry") setReceipt(null);
        }
        let saved = history.current.get(next.folder);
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
    setConfirm(false);
    void act("Moving to Trash", async () => {
      const result = await invoke<{ receipt: Receipt; view: View }>(
        "trash_paths",
        { session: view?.session, paths: [...picked] },
      );
      restore.current = "receipt";
      history.current.clear();
      setReceipt(result.receipt);
      setView(result.view);
      setPickedRows([]);
      setBytes(0);
      setPage(0);
      setInspected(null);
    });
  }
  async function stop() {
    try {
      await invoke("stop_scan", { request: request.current });
    } catch (error) {
      setMessage(String(error));
    }
  }
  return (
    <>
      <div ref={shell} className="shell" aria-hidden={confirm || undefined}>
        <header className="toolbar">
          <span className="brand">
            <img
              src={
                new URL("../src-tauri/icons/32x32.png", import.meta.url).href
              }
              alt=""
            />
            SpaceGlance
          </span>
          <nav className="toolbar-actions" aria-label="Scan and review">
            {view && (
              <button disabled={busy} onClick={() => scan("mac")}>
                Scan Mac
              </button>
            )}
            <button disabled={busy} onClick={() => scan("folder")}>
              Scan a folder…
            </button>
            <button disabled={busy} onClick={() => scan("app")}>
              Review an app…
            </button>
          </nav>
        </header>
        <main className="workspace" ref={main}>
          {!view ? (
            <Start busy={busy} scanning={scanning} onScan={() => scan("mac")} />
          ) : (
            <>
              {receipt && (
                <TransferReceipt
                  receipt={receipt}
                  busy={busy}
                  onRetry={(path) => scan("retry", path)}
                />
              )}
              <Results
                view={view}
                busy={busy}
                picked={picked}
                onToggle={toggle}
                onBrowse={(path) => scan("browse", path)}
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
        {message && (
          <div className="notice" role="alert">
            {message === "Scan stopped." && view
              ? "Scan stopped. Your previous results and selection are still here."
              : message}
          </div>
        )}
        {scanning ? (
          <section className="scan-status" aria-label="Scan progress">
            <div className="scan-status-copy">
              <strong role="status">Scanning files…</strong>
              <div className="scan-path" dir="ltr" title={scanFolder}>
                {scanFolder || "Reading storage…"}
              </div>
              <div className="scan-track" aria-hidden="true" />
            </div>
            <button className="quiet" onClick={stop}>Stop scan</button>
          </section>
        ) : busy && (
          <div className="notice" role="status">
            {phase}…
          </div>
        )}
        {view && (
          <footer className="selection-bar" aria-label="Trash selection">
            <div
              className="selection-summary"
              aria-live="polite"
              aria-atomic="true"
            >
              <strong>{picked.size} selected</strong>
              {picked.size > 0 && <span>· {size(bytes)} estimated</span>}
            </div>
            <div className="selection-actions">
              <button
                className="quiet"
                disabled={busy || !picked.size}
                onClick={() => select([])}
              >
                Clear
              </button>
              <button
                ref={review}
                className="primary"
                disabled={busy || !picked.size}
                onClick={() => {
                  if (!inFlight.current) setConfirm(true);
                }}
              >
                Review selection
              </button>
            </div>
          </footer>
        )}
      </div>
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
