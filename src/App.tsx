import StorageSphere from "./StorageSphere";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Results from "./Results";
import Breadcrumbs from "./Breadcrumbs";
import { scanHistory } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import type { Access } from "./ScanAccess";
import ScanAccess, { readAccess } from "./ScanAccess";
import ScanProgress, { progressStore } from "./ScanProgress";
import type { ProgressEvent } from "./ScanProgress";
import Start, { sources } from "./Start";
import type { Source } from "./Start";
import Icon from "./Icon";
import Sheet from "./Sheet";
import ReviewDialog from "./ReviewDialog";
import { allocationRows, ROWS_PER_PAGE, size } from "./model";
import type { FileTypesPosition, Receipt, Revealed, Row, View, VolumeStats } from "./model";
import { enter, useMotion } from "./motion";

type Mode = "restore" | "app" | "mac" | "folder" | "library" | "refresh" | "retry";
interface Position {
  page: number;
  inspected: string | null;
  revealed: Revealed;
  scrollTop: number;
  tableScrollTop?: number;
  focusPath: string | null;
  reveal?: boolean;
  ascending?: boolean;
  types?: FileTypesPosition | null;
}

interface TypeOrigin {
  folder: string;
  position: Position;
  previousVisitId?: number;
}

interface FolderVisit {
  id: number;
  path: string;
  position: Position | null;
  typeOrigins: TypeOrigin[];
}

interface FolderIntent {
  path: string;
  typeItem?: string;
  back?: FolderVisit;
  backToTypes?: TypeOrigin;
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
  const [recoveryOpener, setRecoveryOpener] = useState<HTMLButtonElement | null>(null);
  const originalPaths = (
    <ul className="original-paths" aria-label="Original paths of moved items">
      {moved.map((item) => (
        <li className="receipt-row" key={item.path}>
          <Icon name="trash" size={16} />
          <div className="row-copy">
            <strong dir="auto">{item.path.split("/").pop()}</strong>
            <span className="path" dir="ltr" tabIndex={0}
              onFocus={event => window.getSelection()?.selectAllChildren(event.currentTarget)}>{item.path}</span>
          </div>
          <span className="item-bytes">{size(item.bytes)}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="receipt">
      <h1 id="receipt-heading" tabIndex={-1}>
        {receipt.count} {receipt.count === 1 ? "item" : "items"} moved to Trash
      </h1>
      <div className="receipt-summary">
        <p>{size(receipt.bytes)} allocated in moved items. Space is not freed immediately.</p>
        {!!moved.length && <button className="secondary" onClick={event => setRecoveryOpener(event.currentTarget)}>
          How to Restore…
        </button>}
      </div>
      {failed.length > 0 && (
        <h2 className="warning">{failed.length} {failed.length === 1 ? "item needs" : "items need"} attention</h2>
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
            aria-label={"Recheck Item " + item.path}
            disabled={busy}
            onClick={() => onRetry(item.path)}
          >
            Recheck Item
          </button>
        </div>
      ))}
      {!!moved.length && (
        <details className="moved-items" open={moved.length <= 5}>
          <summary>Moved to Trash · {moved.length}</summary>
          <p>Original paths · Open Trash in Finder to put these items back.</p>
          {originalPaths}
        </details>
      )}
      {recoveryOpener && (
        <Sheet
          title="Restore items from Trash in Finder"
          closeLabel="Back to Receipt"
          returnFocus={recoveryOpener}
          onClose={() => setRecoveryOpener(null)}
        >
          <p>Open Trash from the Dock. Control-click an item and choose <strong>Put Back</strong>.
            If that option is missing, drag the item to its original folder in Finder.</p>
          <p className="warning">If a name is already in use, cancel the move to avoid replacing an existing item.</p>
          <h3>Original paths</h3>
          {originalPaths}
        </Sheet>
      )}
    </section>
  );
}

export default function App() {
  const [view, setView] = useState<View | null>(null);
  const [pickedRows, setPickedRows] = useState<Row[]>([]);
  const [bytes, setBytes] = useState<number | null>(0);
  const selectionQueue = useRef<Row[][]>([]);
  const [phase, setPhase] = useState("");
  const [samples] = useState(progressStore);
  const [startupVolume, setStartupVolume] = useState<VolumeStats | null>();
  const [retryScan, setRetryScan] = useState<{ mode: Mode; path?: string } | null>(null);
  const [scanVolume, setScanVolume] = useState<VolumeStats | null>(null);
  const [scanPath, setScanPath] = useState<string | null>(null);
  const [startupScan, setStartupScan] = useState(false);
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [page, setPage] = useState(0);
  const [coverage, setCoverage] = useState(false);
  const coverageOpener = useRef<HTMLElement | null>(null);
  const [inspected, setInspected] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed>(null);
  const main = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [types, setTypes] = useState<FileTypesPosition | null>(null);
  const [typeOrigins, setTypeOrigins] = useState<TypeOrigin[]>([]);
  const typeOrigin = typeOrigins[typeOrigins.length - 1];
  const [backTrail, setBackTrail] = useState<FolderVisit[]>([]);
  const backVisit = backTrail[backTrail.length - 1];
  const [reloadFolder, setReloadFolder] = useState<FolderIntent | null>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const [access, setAccess] = useState(readAccess);
  const scannedAccess = useRef(access);
  const [savedScan, setSavedScan] = useState<HistoryStatus | null>(null);
  const [askRemember, setAskRemember] = useState(false);
  useEffect(() => {
    let current = true;
    void Promise.resolve().then(() => current ? scanHistory(readAccess()) : null).then(status => {
      if (current && status) setSavedScan(status);
    }).catch(() => { /* Keep scanning available if private storage is unavailable. */ });
    return () => { current = false; };
  }, []);
  const [settings, setSettings] = useState<"first" | "edit" | "locked" | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!phase && retryScan && !settings) retryButton.current?.focus();
  }, [retryScan, phase, settings]);
  const lastResultFocus = useRef<HTMLElement | null>(null);
  const previous = useRef<Position | "receipt" | null>(null);
  const [home, setHome] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [ascending, setAscending] = useState(false);
  const [scanSource, setScanSource] = useState<Source>("start");
  const [stopping, setStopping] = useState(false);
  const review = useRef<HTMLButtonElement>(null);
  const pickerFocus = useRef<HTMLElement | null>(null);
  const returnToReview = useRef(false);
  const job = useRef<{ id: string; started: boolean; cancel: boolean } | null>(null);
  const ready = useRef<Promise<void> | null>(null);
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
  const [localFocus, setLocalFocus] = useState<{ request: number; position: Position | null }>();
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
  const startVisible = !scanning && (home || !view);
  const showingResults = view && !home && !scanning && !showReceipt;
  const explorer = showingResults && !view.app;
  const overview = explorer && view.folder === "/";
  const disk = startupVolume?.name || "Startup disk";
  const scope = startupScan ? disk : scanPath?.split("/").pop() || (scanSource === "app" ? "App review" : "Selected folder");
  const volume = startVisible || (startupScan && phase === "Preparing scan")
    ? startupVolume
    : scanning ? scanVolume : view?.volume;
  const free = volume && volume.total > 0 && Number.isFinite(volume.available)
    ? Math.max(0, Math.min(1, volume.available / volume.total)) : undefined;

  useEffect(() => {
    if (!startVisible) return;
    let current = true;
    void invoke<VolumeStats | null>("startup_volume")
      .then(snapshot => {
        if (current) setStartupVolume(snapshot && snapshot.total > 0 ? snapshot : null);
      })
      .catch(() => { if (current) setStartupVolume(null); });
    return () => { current = false; };
  }, [startVisible]);

  useMotion(shell, [], (root) => {
    const toolbar = root.querySelector(".toolbar");
    if (toolbar) enter(toolbar, { y: -4 });
  });
  useMotion(main, [startVisible, showReceipt, scanning, view?.session, coverage], (root) => {
    const panel = root.querySelector(".pane:not([aria-hidden]), .receipt");
    if (panel) enter(panel, { y: 8 });
  });
  useMotion(shell, [message, reloadFolder], (root) => {
    const notice = root.querySelector(".notice");
    if (notice && (message || reloadFolder)) enter(notice, { y: 4 });
  });
  useLayoutEffect(() => {
    if (reloadFolder) reloadButton.current?.focus();
  }, [reloadFolder]);

  async function sendStop(id: string) {
    try {
      await invoke("stop_scan", { request: id });
    } catch (error) {
      if (job.current?.id !== id) return;
      job.current.cancel = false;
      setStopping(false);
      setMessage("Couldn’t cancel the scan. Try again. " + String(error));
    }
  }

  function stop() {
    const current = job.current;
    if (!current || current.cancel) return;
    current.cancel = true;
    setStopping(true);
    setMessage("");
    if (current.started) void sendStop(current.id);
  }

  useLayoutEffect(() => {
    let mounted = true;
    const preferences = listen("scan-settings", () => {
      if (mounted && !document.querySelector("dialog[open]")) setSettings(inFlight.current ? "locked" : "edit");
    });
    const listener = listen<{ request: string; volume: VolumeStats | null; scope?: string | null }>(
      "scan-started",
      ({ payload }) => {
        const current = job.current;
        if (!mounted || !current || current.id !== payload.request || current.started) return;
        current.started = true;
        if (current.cancel) void sendStop(current.id);
        setScanVolume(payload.volume);
        setScanPath(payload.scope ?? null);
        setPhase("Scanning");
      },
    );
    const updates = listen<ProgressEvent>("scan-progress", ({ payload }) => {
      if (mounted && job.current?.id === payload.request) samples.update(payload);
    });
    const registrations = [preferences, listener, updates];
    ready.current = Promise.all(registrations).then(() => {});
    void ready.current.catch(() => {});
    return () => {
      mounted = false;
      for (const registration of registrations) void registration.then(dispose => dispose(), () => {});
    };
  }, [samples]);
  useLayoutEffect(() => {
    if (!explorer) {
      setCoverage(false);
      coverageOpener.current = null;
    } else if (!coverage && coverageOpener.current) {
      const opener = coverageOpener.current;
      (opener.isConnected ? opener : main.current?.querySelector<HTMLElement>(".coverage-link"))
        ?.focus({ preventScroll: true });
      coverageOpener.current = null;
    }
  }, [coverage, explorer]);
  useEffect(() => {
    if (!explorer) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented ||
        document.querySelector("dialog[open]") || reloadFolder) return;
      event.preventDefault();
      if (coverage) setCoverage(false);
      else if (loadingFolder) cancelFolder();
      else shell.current?.querySelector<HTMLButtonElement>(".back")?.click();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [explorer, loadingFolder, coverage, reloadFolder]);
  useLayoutEffect(() => {
    if (!confirm && returnToReview.current) {
      returnToReview.current = false;
      review.current?.focus();
    }
  }, [confirm]);
  useLayoutEffect(() => {
    if (!view || !main.current || home || scanning || retryButton.current) return;
    const position = restore.current;
    restore.current = null;
    focusPosition(position);
  }, [view?.session, home, scanning]);

  // Switching between a file type and its row in the same folder keeps the
  // session. Restore focus when React commits that request's destination.
  useLayoutEffect(() => {
    if (localFocus?.request === serial.current) focusPosition(localFocus.position);
  }, [localFocus]);

  function focusPosition(position: Position | "receipt" | null) {
    if (!main.current) return;
    const row =
      position && position !== "receipt" && position.focusPath
        ? main.current.querySelector<HTMLElement>(
            (position.types ? '[data-type-item="' : '[data-inspect-path="') + CSS.escape(position.focusPath) + '"]',
          )
        : null;
    const focus =
      row ??
      document.getElementById(
        position === "receipt" ? "receipt-heading" : position?.types ? "file-types-heading" : "result-heading",
      );
    focus?.focus({ preventScroll: true });
    (main.current.querySelector(".allocation-pane") ?? main.current).scrollTop =
      position && position !== "receipt" ? position.scrollTop : 0;
    const table = main.current.querySelector(".table-scroll");
    if (table)
      table.scrollTop =
        position && position !== "receipt" ? (position.tableScrollTop ?? 0) : 0;
    if (position && position !== "receipt" && position.reveal) {
      focus?.scrollIntoView({ block: "nearest" });
    }
  }

  async function act(label: string, operation: () => Promise<void>) {
    if (inFlight.current) return;
    cancelFolder();
    inFlight.current = true;
    setReloadFolder(null);
    setRetryScan(null);
    setPhase(label);
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setMessage(String(error));
    } finally {
      inFlight.current = false;
      job.current = null;
      setStopping(false);
      samples.update(null);
      setScanVolume(null);
      setScanPath(null);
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

  function changeTypes(position: FileTypesPosition | null) {
    if (inFlight.current) return;
    cancelFolder();
    setReloadFolder(null);
    setTypes(position);
  }

  function dismissReload() {
    setReloadFolder(null);
    document.getElementById(types ? "file-types-heading" : "result-heading")?.focus();
  }

  function capturePosition(path: string, typeItem?: string): Position {
    return {
      page,
      inspected: inspected ?? (view ? allocationRows(view, revealed, picked, failures)[0]?.path : null) ?? null,
      revealed,
      ascending,
      types,
      scrollTop: (main.current?.querySelector(".allocation-pane") ?? main.current)?.scrollTop ?? 0,
      tableScrollTop: main.current?.querySelector(".table-scroll")?.scrollTop ?? 0,
      focusPath: typeItem ?? (types
        ? document.activeElement?.getAttribute("data-type-item") ?? null
        : view?.rows.some((row) => row.path === path) ? path : inspected),
    };
  }

  const pageSerial = useRef(0);
  // A repeated chart click still needs its own post-commit focus request.
  const [pageFocus, setPageFocus] = useState<{ path: string }>();
  useLayoutEffect(() => {
    if (pageFocus) main.current?.querySelector<HTMLElement>(
      '[data-inspect-path="' + CSS.escape(pageFocus.path) + '"]',
    )?.focus();
  }, [pageFocus]);
  async function readPage(source: View, page: number, ascending: boolean, focus?: string, revealed: Revealed = null) {
    const listing = await invoke<Pick<View, "rows" | "paging">>("folder_page", {
      session: source.session, page: { page, ascending, focus, revealed: typeof revealed === "string" ? revealed : null },
    });
    return { ...source, ...listing };
  }
  async function changePage(page: number, focus?: string, nextReveal = revealed, order = ascending) {
    if (!view || busy || (view.paging && loadingFolder)) return;
    const serial = ++pageSerial.current;
    try {
      if (view.paging) {
        const next = await readPage(view, page, order, focus, nextReveal);
        if (serial !== pageSerial.current) return;
        focus ??= next.rows[0]?.path;
        setView(next);
        page = next.paging!.page;
      }
      setPage(page);
      setAscending(order);
      setInspected(focus ?? null);
      setRevealed(nextReveal);
      if (focus) setPageFocus({ path: focus });
    } catch (error) {
      if (serial === pageSerial.current) setMessage(String(error));
    }
  }
  useLayoutEffect(() => { pageSerial.current++; }, [view?.session, busy, loadingFolder, home, types]);

  function showTypeItem(view: View, path: string) {
    const index = allocationRows(view, path, picked, failures).findIndex((row) => row.path === path);
    if (index < 0) return null;
    return {
      page: view.paging?.page ?? Math.floor(index / ROWS_PER_PAGE),
      inspected: path,
      revealed: path,
      focusPath: path,
      scrollTop: 0,
      reveal: true,
    };
  }

  function applyPosition(position: Position | null) {
    setTypes(position?.types ?? null);
    setAscending(position?.ascending ?? false);
    setPage(position?.page ?? 0);
    setInspected(position?.inspected ?? null);
    setRevealed(position?.revealed ?? null);
  }

  function openTypeParent(item: string) {
    const path = item.slice(0, item.lastIndexOf("/")) || "/";
    void browse({ path, typeItem: item });
  }

  function rewindFolderTrail(trail: FolderVisit[], origin: TypeOrigin) {
    const index = trail.findIndex((visit) => visit.id === origin.previousVisitId);
    return trail.slice(0, index + 1);
  }

  function backToTypes() {
    if (typeOrigin) void browse({ path: typeOrigin.folder, backToTypes: typeOrigin });
  }

  async function browse(intent: FolderIntent, reload = false) {
    if (!view || inFlight.current) return;
    cancelFolder();
    setReloadFolder(null);
    const id = ++serial.current;
    folderRequest.current = id;
    setLoadingFolder(true);
    setMessage("");
    const { path, typeItem } = intent;
    const current = capturePosition(path, typeItem);
    const args = { path, typeItem: typeItem ?? null, session: view.session, request: id };
    try {
      if (intent.backToTypes && path === view.folder) {
        const origin = intent.backToTypes;
        const item = origin.position.types ? origin.position.focusPath : null;
        const valid = !item || await invoke<boolean>("validate_type_item", {
          session: view.session, typeItem: item, focusOnly: true,
        });
        if (folderRequest.current !== id) return;
        if (view.paging) {
          const next = await readPage(view, valid ? origin.position.page : 0, valid && !!origin.position.ascending,
            valid ? origin.position.inspected ?? undefined : undefined, valid ? origin.position.revealed : null);
          if (folderRequest.current !== id) return;
          setView(next);
        }
        const position = valid ? origin.position : null;
        applyPosition(position);
        setLocalFocus({ request: id, position });
        setTypeOrigins((origins) => origins.slice(0, -1));
        setBackTrail((trail) => rewindFolderTrail(trail, origin));
        return;
      }
      if (typeItem && path === view.folder) {
        await invoke("validate_type_item", { session: view.session, typeItem });
        if (folderRequest.current !== id) return;
        const target = view.paging ? await readPage(view, 0, false, typeItem) : view;
        if (folderRequest.current !== id) return;
        setTypeOrigins((origins) => [...origins, { folder: view.folder, position: current, previousVisitId: backVisit?.id }]);
        setView(target);
        const position = showTypeItem(target, typeItem);
        applyPosition(position);
        setLocalFocus({ request: id, position });
        return;
      }
      const result = await invoke<"ready" | "reloadRequired">("prepare_folder", { ...args, reload });
      if (folderRequest.current !== id) return;
      if (result === "reloadRequired") {
        setReloadFolder(intent);
        return;
      }
      const saved = intent.backToTypes
        ? intent.backToTypes.position
        : intent.back
          ? intent.back.position
          : history.current.get(path) ?? null;
      const restoreTypeItem = !typeItem && saved?.types ? saved.focusPath : null;
      // Activation switches the native session. Serialize this short commit with file actions.
      inFlight.current = true;
      setPhase("Opening folder");
      const next = await invoke<View>("activate_folder", {
        ...args,
        preserve: [...picked],
        restoreTypeItem,
        page: typeItem ? { focus: typeItem } : {
          page: saved?.page ?? 0, ascending: !!saved?.ascending,
          revealed: typeof saved?.revealed === "string" ? saved.revealed : null,
          focus: saved?.types ? saved.inspected : saved?.focusPath ?? saved?.inspected,
        },
      });
      history.current.set(view.folder, current);
      let restored = next.typeFocusValid === false ? null : saved;
      if (typeItem) {
        setTypeOrigins((origins) => [...origins, { folder: view.folder, position: current, previousVisitId: backVisit?.id }]);
        restored = showTypeItem(next, typeItem);
      } else if (intent.backToTypes) {
        setTypeOrigins((origins) => origins.slice(0, -1));
      } else if (intent.back) {
        const previousOrigins = intent.back.typeOrigins;
        setTypeOrigins(next.typeFocusValid === false
          ? previousOrigins.filter((origin) => origin.position.focusPath !== restoreTypeItem)
          : previousOrigins);
      }
      setBackTrail((trail) => {
        if (intent.backToTypes) return rewindFolderTrail(trail, intent.backToTypes);
        if (intent.back) return trail.slice(0, -1);
        return [...trail.slice(-63), { id, path: view.folder, position: current, typeOrigins }];
      });
      restore.current = restored;
      applyPosition(restored);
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

  // Native pickers temporarily disable their trigger. Restore keyboard and
  // VoiceOver focus only after React re-enables it, without activating the app.
  useLayoutEffect(() => {
    if (busy || !pickerFocus.current) return;
    const target = pickerFocus.current;
    pickerFocus.current = null;
    if (document.activeElement === document.body || !document.activeElement) {
      target.focus({ preventScroll: true });
    }
  }, [busy]);

  // Do not let refresh or cached navigation reuse a previous, broader policy.
  useLayoutEffect(() => {
    if (busy || view?.root !== "/" || scannedAccess.current === access) return;
    setAskRemember(false);
    cancelFolder();
    setView(null);
    setHome(true);
    setTypes(null);
    setBackTrail([]);
    setTypeOrigins([]);
    setReloadFolder(null);
    setMessage("Scan Mac again to use your new access settings.");
    history.current.clear();
    previous.current = null;
  }, [access, busy, view]);

  async function updateHistory(scope: Access, enabled: boolean | undefined, clear: boolean) {
    const status = await scanHistory(scope, enabled, clear);
    setSavedScan(status);
    if ((clear || enabled === false) && view?.savedAt) {
      cancelFolder();
      setView(null);
      setHome(true);
      setTypes(null);
      setTypeOrigins([]);
      setBackTrail([]);
      history.current.clear();
      previous.current = null;
    }
  }

  async function saveResult(session: number) {
    setPhase("Saving scan");
    setSavedScan(await invoke<HistoryStatus>("save_scan", {session}));
  }

  function remember(enabled: boolean) {
    if (!view || !access) return;
    setAskRemember(false);
    void act("Updating scan history", async () => {
      await updateHistory(access, enabled, false);
      if (enabled) await saveResult(view.session);
    });
  }

  function scan(mode: Mode, path?: string, trigger?: HTMLButtonElement, preference = access) {
    if (inFlight.current) return;
    const policy = mode === "mac" || mode === "restore" ? preference : null;
    if ((mode === "mac" || mode === "restore") && !policy) {
      setSettings("first");
      return;
    }
    cancelFolder();
    setStartupScan(
      mode === "mac" || (mode === "refresh" && view?.folder === "/"),
    );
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
      mode === "restore" ? "Opening saved scan" : mode === "mac" || mode === "refresh" || mode === "retry"
        ? "Preparing scan"
        : "Choosing",
      async () => {
        const id = String(++serial.current);
        if (mode !== "restore") job.current = { id, started: false, cancel: false };
        let next: View | null;
        try {
          if (mode !== "restore") {
            await ready.current;
            if (job.current?.cancel) {
              setMessage("Scan stopped.");
              return;
            }
          }
          next = mode === "restore"
            ? await invoke<View>("restore_scan", { access: policy?.mode, folders: policy?.folders })
            : await invoke<View | null>("run_scan", {
                mode,
                access: policy?.mode,
                folders: policy?.folders,
                path: path ?? null,
                request: id,
                session: view?.session ?? 0,
                preserve: mode === "retry" ? [...picked].filter((p) => p !== path) : null,
              });
        } catch (error) {
          if (String(error) !== "Scan stopped.") setRetryScan({ mode, path });
          throw error;
        }
        job.current = null;
        if (!next) {
          pickerFocus.current = trigger?.isConnected
            ? trigger
            : document.getElementById("scan-title") ??
              shell.current?.querySelector<HTMLButtonElement>('.sources [data-source="start"]') ?? null;
          return;
        }
        if (mode === "mac" || mode === "restore") scannedAccess.current = policy;
        previous.current = null;
        setHome(false);
        setPhase(next.canSave ? "Checking scan history" : "");
        setShowReceipt(false);
        setTypes(null);
        if (mode === "refresh" && view) {
          const refreshed = view.folder;
          const within = (folder: string, path: string) =>
            folder === path || path.startsWith(folder === "/" ? folder : folder + "/");
          const affected = (folder: string) => within(refreshed, folder) ||
            (next.refreshListingChanged === true && folder !== "/" && within(folder, refreshed));
          const validOrigin = ({ folder }: TypeOrigin) => !affected(folder);
          for (const folder of history.current.keys()) {
            if (affected(folder)) history.current.delete(folder);
          }
          setTypeOrigins((origins) => origins.filter(validOrigin));
          setBackTrail((trail) => trail.map((visit) => ({
            ...visit,
            position: affected(visit.path) ? null : visit.position,
            typeOrigins: visit.typeOrigins.filter(validOrigin),
          })));
        } else {
          setTypeOrigins([]);
          setBackTrail([]);
          history.current.clear();
        }
        setPickedRows(
          mode === "retry" ? pickedRows.filter((row) => row.path !== path) : [],
        );
        setBytes(next.selectedBytes ?? 0);
        if (mode !== "retry") setReceipt(null);
        let saved: Position | undefined;
        if (mode === "retry" && path) {
          const index = allocationRows(next, path, picked, failures).findIndex((row) => row.path === path);
          if (index >= 0) {
            saved = {
              page: Math.floor(index / ROWS_PER_PAGE),
              inspected: path,
              revealed: path,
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
        setRevealed(saved?.revealed ?? null);
        setView(next);
        if (next.canSave && JSON.stringify(readAccess()) === JSON.stringify(scannedAccess.current)) {
          const status = await scanHistory(scannedAccess.current);
          setSavedScan(status);
          if (status.enabled === null) setAskRemember(true);
          else if (status.enabled) await saveResult(next.session);
        } else if (next.scanSummary && !next.savedAt && savedScan?.enabled && !next.canSave) {
          setMessage("The scan index is unavailable. The last saved scan was kept.");
        }
      },
    );
  }

  async function select(rows: Row[]) {
    const queue = selectionQueue.current;
    if (!view || confirm || (inFlight.current && !queue.length)) return;
    queue.push(rows);
    setPickedRows(rows);
    setBytes(null);
    if (queue.length > 1) return;

    // A deselection releases the native identity retained across Recheck Item.
    // Preserve it in order even when the same path is immediately reselected.
    cancelFolder();
    inFlight.current = true;
    setReloadFolder(null);
    setMessage("");
    let accepted = pickedRows;
    let total = bytes;
    try {
      while (queue.length) {
        const snapshot = queue[0];
        try {
          total = await invoke<number>("selection_bytes", {
            session: view.session,
            paths: snapshot.map((row) => row.path),
          });
          accepted = snapshot;
        } catch (error) {
          if (queue.length === 1) {
            setPickedRows(accepted);
            setMessage(String(error));
          }
        }
        queue.shift();
      }
    } finally {
      queue.length = 0;
      inFlight.current = false;
      setBytes(total);
    }
  }

  function toggle(row: Row) {
    const queue = selectionQueue.current;
    const rows = queue[queue.length - 1] ?? pickedRows;
    void select(
      rows.some((other) => other.path === row.path)
        ? rows.filter((other) => other.path !== row.path)
        : [...rows, row],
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
      setBackTrail([]);
      setTypes(null);
      setTypeOrigins([]);
      history.current.clear();
      setReceipt(result.receipt);
      setShowReceipt(true);
      setAscending(false);
      setView(result.view);
      setPickedRows([]);
      setBytes(0);
      setPage(0);
      setInspected(null);
      setRevealed(null);
    });
  }
  function choose(id: Source, trigger: HTMLButtonElement) {
    // Start only hides results. It does not replace the session being validated.
    if (inFlight.current && !(id === "start" && selectionQueue.current.length)) return;
    cancelFolder();
    if (id === "start") {
      if (!home && view) {
        const focused = lastResultFocus.current;
        const path = focused?.isConnected ? focused.dataset.typeItem ?? focused.dataset.inspectPath : undefined;
        previous.current = showReceipt ? "receipt" : capturePosition(view.folder, path);
        lastResultFocus.current = null;
      }
      setHome(true);
      setReloadFolder(null);
      setMessage("");
      requestAnimationFrame(() =>
        document.getElementById("scan-title")?.focus(),
      );
    } else scan(id, undefined, trigger);
  }
  const navigation = <>
    {scanning ? <strong className="scope" title={scanPath ?? scope}>{scope}</strong> : explorer ? (
      <>
        {!coverage && (
          <button className="back nav-icon" data-source={backVisit ? undefined : "start"}
            aria-label={backVisit ? "Back to folder " + (backVisit.path.split("/").pop() || "/") : "Back"}
            title={backVisit ? "Back" : "Back to Start"}
            disabled={busy || (!!backVisit && bytes === null)}
            onClick={event => backVisit ? void browse({ path: backVisit.path, back: backVisit })
              : choose("start", event.currentTarget)}><Icon name="right" size={16} /></button>
        )}
        {backVisit && !coverage && (
          <button className="nav-icon" data-source="start" title="Start" aria-label="Start" disabled={busy}
            onClick={event => choose("start", event.currentTarget)}><Icon name="house" size={16} /></button>
        )}
        <Breadcrumbs key={view.session} view={view} disk={disk}
          disabled={busy || coverage || bytes === null}
          onBrowse={path => void browse({ path })}
          onReveal={coverage ? undefined : () => void act("Opening Finder", () =>
            invoke("reveal_in_finder", { session: view.session, path: view.folder }))} />
        {coverage ? <button className="tertiary" onClick={() => setCoverage(false)}>Done</button> : <>
          <div className="view-switch" role="group" aria-label="View">
            <button disabled={busy || bytes === null} aria-pressed={!types} onClick={() => changeTypes(null)}>Folders</button>
            <button disabled={busy || bytes === null} aria-pressed={!!types} onClick={() => changeTypes(types ?? { label: null, page: 0 })}>File Types</button>
          </div>
          <button className="rescan" disabled={busy || bytes === null} title={view.savedAt ? "Start a new Scan Mac" : "Rescan " + view.folder}
            onClick={() => scan(view.savedAt ? "mac" : "refresh")}>
            <span aria-hidden="true">↻</span> {view.savedAt ? "Scan Mac" : "Rescan"}
          </button>
        </>}
      </>
    ) : !startVisible && sources.map((item) => (
      <button key={item.id} className="source-button" data-source={item.id}
        title={item.name} aria-label={item.name}
        disabled={busy || (bytes === null && item.id !== "start")}
        onClick={(event) => choose(item.id, event.currentTarget)}>
        <Icon name={item.icon} size={18} />
        <span>{item.name}</span>
      </button>
    ))}
    <button className="home-settings" aria-label="Settings" title="Settings" onClick={() => setSettings(inFlight.current ? "locked" : "edit")}>
      {startVisible && "Settings"} <img src={new URL("./icons/home-settings.svg", import.meta.url).href} alt="" />
    </button>
  </>;
  const screen = scanning ? "scan" : startVisible ? "home" : coverage ? "coverage" : overview ? "overview" : explorer ? "folder" : null;
  return (
    <>
      <div ref={shell} data-screen={screen} className={`shell${screen ? " split" : ""}${isTauri() ? " native" : ""}`}>
        <header className="toolbar">
          {startVisible && <strong className="brand">SpaceGlance</strong>}
          <nav className="sources" aria-label="Sources">{navigation}</nav>
        </header>
        <div
          className={
            showingResults && !view.app && view.folder !== "/"
              ? "main-column folder-column"
              : "main-column"
          }
        >
          <main
            className="workspace"
            ref={main}
            onFocusCapture={(event) => {
              if (showingResults && main.current?.contains(event.target))
                lastResultFocus.current = event.target;
            }}
          >
            <div className="sphere-layer" hidden={!screen}>
              <StorageSphere ambient={scanning || !!explorer} free={free} scanning={scanning} label={startVisible}
                open={startVisible && savedScan?.last && !busy ? () => scan("restore") : undefined} />
            </div>
            {scanning ? (
              <ScanProgress source={scanSource} startup={startupScan} scope={scope}
                active={phase === "Scanning"} stopping={stopping}
                free={free} samples={samples} onStop={stop} />
            ) : !view || home ? (
              <Start
                access={access}
                history={savedScan}
                onRestore={() => scan("restore")}
                onScan={() => scan("mac")}
                volume={startupVolume}
                busy={busy || bytes === null}
                onChoose={choose}
                resume={view ? (showReceipt ? "receipt" : "results") : undefined}
                onResume={() => {
                  restore.current = previous.current;
                  setHome(false);
                }}
              />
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
                {receipt && !coverage && (
                  <button className="show-receipt"
                    onClick={() => {
                      if (inFlight.current) return;
                      cancelFolder();
                      setReloadFolder(null);
                      setShowReceipt(true);
                      requestAnimationFrame(() =>
                        document.getElementById("receipt-heading")?.focus(),
                      );
                    }}
                  >
                    View transfer receipt
                  </button>
                )}
                {!coverage && !!view.unavailableRoots?.length && (
                  <div className="notice" role="status">
                    Some custom folders are unavailable. Choose them again to restore access.{" "}
                    <button onClick={() => setSettings(inFlight.current ? "locked" : "edit")}>Review Folders…</button>
                  </div>
                )}
                <Results
                  key={view.session}
                  disk={disk}
                  coverageOpen={coverage}
                  onCoverage={trigger => {
                    coverageOpener.current = trigger;
                    setCoverage(true);
                  }}
                  onSettings={() => setSettings("edit")}
                  view={view}
                  ascending={ascending}
                  onSort={() => {
                    const path = inspected ?? allocationRows(view, revealed, picked, failures)[0]?.path;
                    if (view.paging) { void changePage(0, path, revealed, !ascending); return; }
                    setInspected(path ?? null);
                    const ordered = allocationRows(view, revealed, picked, failures, !ascending);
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
                  browseDisabled={busy || bytes === null}
                  picked={picked}
                  onToggle={toggle}
                  onBrowse={(path) => void browse({ path })}
                  types={types}
                  onTypes={changeTypes}
                  onTypeParent={openTypeParent}
                  onBackToTypes={typeOrigin ? backToTypes : undefined}
                  onRefresh={() => scan(view.savedAt ? "mac" : "refresh")}
                  onLibrary={(trigger) => scan("library", undefined, trigger)}
                  onReveal={(path) =>
                    void act("Opening Finder", () =>
                      invoke("reveal_in_finder", {
                        session: view.session,
                        path,
                      }),
                    )
                  }
                  page={page}
                  onPage={changePage}
                  revealed={revealed}
                  inspected={inspected}
                  onInspect={setInspected}
                  failures={failures}
                />
              </>
            )}
          </main>
          {message && (
            <div className="notice" role="alert">
              {message === "Scan stopped."
                ? view ? "Scan cancelled. Your previous results and selection are still here." : "Scan cancelled."
                : message}
              {retryScan && <>
                <button className="primary" ref={retryButton} onClick={() => scan(retryScan.mode, retryScan.path)}>Try Again</button>
                <button onClick={() => {
                  setMessage("");
                  document.getElementById(startVisible ? "scan-title" : "result-heading")?.focus();
                }}>Back</button>
              </>}
            </div>
          )}
          {reloadFolder && (
            <div className="notice" role="status" onKeyDown={(event) => {
              if (event.key === "Escape") dismissReload();
            }}>
              This folder’s saved results are unavailable. Scan this folder to open it.{" "}
              <button ref={reloadButton} onClick={() => void browse(reloadFolder, true)}>
                Scan Folder
              </button>{" "}
              <button onClick={dismissReload}>Cancel</button>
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
          {showingResults && !coverage && view.root !== "/" && (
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
                    <span> · {bytes === null ? "Calculating…" : size(bytes) + " allocated"}</span>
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
                    onClick={() => void select([])}
                  >
                    Clear
                  </button>
                )}
                <button
                  ref={review}
                  className="primary"
                  disabled={busy || loadingFolder || bytes === null || !picked.size}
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
      {askRemember && !settings && !busy && view?.canSave && (
        <Sheet title="Remember your last scan?" closeLabel="Don’t Save" onClose={() => remember(false)}
          action={<button className="primary" onClick={() => remember(true)}>Remember Scan</button>}>
          <p>Browse your last Scan Mac results after reopening SpaceGlance. File names, paths and sizes stay on this Mac.</p>
          <small>Each new Mac scan replaces the last one. Change this in Settings.</small>
        </Sheet>
      )}
      {settings && (
        <ScanAccess locked={settings === "locked"} scope={scope} history={savedScan} updateHistory={updateHistory} unavailable={view?.unavailableRoots ?? []} first={settings === "first"} onClose={() => {
            setSettings(null);
            if (settings === "locked" && !scanning) requestAnimationFrame(() => {
              if (!document.querySelector("dialog[open]")) {
                (retryButton.current ?? document.getElementById(startVisible ? "scan-title" : "result-heading"))?.focus();
              }
            });
          }}
          onSave={(next) => {
            setSettings(null);
            if (JSON.stringify(next) !== JSON.stringify(access)) {
              setAskRemember(false);
              setAccess(next);
            }
            if (settings === "first") scan("mac", undefined, undefined, next);
          }} />
      )}
      {confirm && bytes !== null && (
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
