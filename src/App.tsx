import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Results from "./Results";
import { scanHistory } from "./ScanHistory";
import type { HistoryStatus } from "./ScanHistory";
import type { Access } from "./ScanAccess";
import ScanAccess, { readAccess } from "./ScanAccess";
import ScanProgress from "./ScanProgress";
import type { ProgressEvent } from "./ScanProgress";
import Start, { sources } from "./Start";
import type { Source } from "./Start";
import Icon from "./Icon";
import Sheet from "./Sheet";
import ReviewDialog from "./ReviewDialog";
import { ROWS_PER_PAGE, size } from "./model";
import type { FileTypesPosition, Receipt, Row, View, VolumeStats } from "./model";
import { enter, useMotion } from "./motion";

type Mode = "restore" | "app" | "mac" | "folder" | "library" | "refresh" | "retry";
interface Position {
  page: number;
  inspected: string | null;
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
  const [recover, setRecover] = useState(false);
  return (
    <section className="receipt">
      <h1 id="receipt-heading" tabIndex={-1}>
        {receipt.count} {receipt.count === 1 ? "item" : "items"} moved to Trash
      </h1>
      <div className="receipt-summary">
        <p>{size(receipt.bytes)} allocated in moved items. Space is not freed immediately.</p>
        {!!moved.length && <button onClick={() => setRecover(true)}>Find in Trash</button>}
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
          <ul>
            {moved.map((item) => (
              <li className="receipt-row" key={item.path}>
                <Icon name="trash" size={16} />
                <span className="path">{item.path}</span>
                <span className="item-bytes">{size(item.bytes)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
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
  const [bytes, setBytes] = useState<number | null>(0);
  const selectionQueue = useRef<Row[][]>([]);
  const [phase, setPhase] = useState("");
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [scanVolume, setScanVolume] = useState<VolumeStats | null>(null);
  const [startupScan, setStartupScan] = useState(false);
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [page, setPage] = useState(0);
  const [inspected, setInspected] = useState<string | null>(null);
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
  const [settings, setSettings] = useState<"first" | "edit" | null>(null);
  const [sidebar, setSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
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
  const [scanHidden, setScanHidden] = useState(false);
  const stayOnStart = useRef(false);
  const [destination, setDestination] = useState<"folder" | "app" | null>(null);
  const pendingSwitch = useRef<"folder" | "app" | null>(null);
  const busy = Boolean(phase);
  const scanning = phase === "Scanning" || phase === "Preparing scan";
  const canNavigate = scanning && startupScan && !stopping;
  const source: Source = scanHidden ? "start" : scanning
    ? scanSource
    : home || !view
      ? "start"
      : view.app
        ? "app"
        : view.root === "/"
          ? "mac"
          : "folder";

  useMotion(shell, [], (root) => {
    const toolbar = root.querySelector(".toolbar");
    if (toolbar) enter(toolbar, { y: -4 });
  });
  const canceled = message === "Scan stopped." && (!view || home);
  const startVisible = !canceled && (scanHidden || (!scanning && (home || !view)));
  useMotion(main, [startVisible, showReceipt], (root) => {
    const panel = root.querySelector(".start, .receipt");
    if (panel) enter(panel);
  });
  useMotion(shell, [message, reloadFolder], (root) => {
    const notice = root.querySelector(".notice");
    if (notice && (message || reloadFolder)) enter(notice, { y: 4 });
  });
  useLayoutEffect(() => {
    if (reloadFolder) reloadButton.current?.focus();
  }, [reloadFolder]);

  useEffect(() => {
    const preferences = listen("scan-settings", () => {
      if (!document.querySelector("dialog[open]")) setSettings("edit");
    });
    const listener = listen<{ request: string; volume: VolumeStats | null }>(
      "scan-started",
      ({ payload }) => {
        if (request.current !== payload.request) return;
        setScanVolume(payload.volume);
        setPhase("Scanning");
      },
    );
    const updates = listen<ProgressEvent>("scan-progress", ({ payload }) => {
      if (request.current === payload.request) setProgress(payload);
    });
    return () => {
      void preferences.then((dispose) => dispose());
      void listener.then((dispose) => dispose());
      void updates.then((dispose) => dispose());
    };
  }, []);
  useLayoutEffect(() => {
    if (!confirm && returnToReview.current) {
      returnToReview.current = false;
      review.current?.focus();
    }
  }, [confirm]);
  useLayoutEffect(() => {
    if (!view || !main.current || home) return;
    const position = restore.current;
    restore.current = null;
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
    main.current.scrollTop =
      position && position !== "receipt" ? position.scrollTop : 0;
    const table = main.current.querySelector(".table-scroll");
    if (table)
      table.scrollTop =
        position && position !== "receipt" ? (position.tableScrollTop ?? 0) : 0;
    if (position && position !== "receipt" && position.reveal) {
      focus?.scrollIntoView({ block: "nearest" });
    }
  }, [view?.session, home]);

  async function act(label: string, operation: () => Promise<void>) {
    if (inFlight.current) return;
    cancelFolder();
    inFlight.current = true;
    setReloadFolder(null);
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
      setDestination(null);
      stayOnStart.current = false;
      setScanHidden(false);
      setProgress(null);
      setScanVolume(null);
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
      inspected: inspected ?? view?.rows[0]?.path ?? null,
      ascending,
      types,
      scrollTop: main.current?.scrollTop ?? 0,
      tableScrollTop: main.current?.querySelector(".table-scroll")?.scrollTop ?? 0,
      focusPath: typeItem ?? (types
        ? document.activeElement?.getAttribute("data-type-item") ?? null
        : view?.rows.some((row) => row.path === path) ? path : inspected),
    };
  }

  const pageSerial = useRef(0);
  async function readPage(source: View, page: number, ascending: boolean, focus?: string) {
    const listing = await invoke<Pick<View, "rows" | "paging">>("folder_page", {
      session: source.session, page: { page, ascending, focus },
    });
    return { ...source, ...listing };
  }
  async function changePage(page: number, focus?: string, order = ascending) {
    if (!view?.paging || busy || loadingFolder) return;
    const serial = ++pageSerial.current;
    try {
      const next = await readPage(view, page, order, focus);
      if (serial !== pageSerial.current) return;
      const path = focus ?? next.rows[0]?.path;
      setView(next);
      setPage(next.paging!.page);
      setAscending(order);
      setInspected(path ?? null);
      if (path) requestAnimationFrame(() => main.current?.querySelector<HTMLElement>(
        '[data-inspect-path="' + CSS.escape(path) + '"]',
      )?.focus());
    } catch (error) {
      if (serial === pageSerial.current) setMessage(String(error));
    }
  }
  useLayoutEffect(() => { pageSerial.current++; }, [view?.session, busy, loadingFolder, home, types]);

  function showTypeItem(view: View, path: string) {
    const index = view.rows.findIndex((row) => row.path === path);
    if (index < 0) return null;
    return {
      page: view.paging?.page ?? Math.floor(index / ROWS_PER_PAGE),
      inspected: path,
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
          const next = await readPage(view, valid ? origin.position.page : 0, valid && !!origin.position.ascending);
          if (folderRequest.current !== id) return;
          setView(next);
        }
        applyPosition(valid ? origin.position : null);
        setTypeOrigins((origins) => origins.slice(0, -1));
        setBackTrail((trail) => rewindFolderTrail(trail, origin));
        requestAnimationFrame(() => {
          if (main.current) main.current.scrollTop = valid ? origin.position.scrollTop : 0;
          const itemButton = valid && item
            ? main.current?.querySelector<HTMLElement>('[data-type-item="' + CSS.escape(item) + '"]')
            : null;
          (itemButton ?? document.getElementById(valid ? "file-types-heading" : "result-heading"))
            ?.focus({ preventScroll: true });
        });
        return;
      }
      if (typeItem && path === view.folder) {
        await invoke("validate_type_item", { session: view.session, typeItem });
        if (folderRequest.current !== id) return;
        const target = view.paging ? await readPage(view, 0, false, typeItem) : view;
        if (folderRequest.current !== id) return;
        setTypeOrigins((origins) => [...origins, { folder: view.folder, position: current, previousVisitId: backVisit?.id }]);
        setView(target);
        applyPosition(showTypeItem(target, typeItem));
        requestAnimationFrame(() => main.current?.querySelector<HTMLElement>(
          '[data-inspect-path="' + CSS.escape(typeItem) + '"]',
        )?.focus());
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
        page: typeItem ? { focus: typeItem } : { page: saved?.page ?? 0, ascending: !!saved?.ascending },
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
        request.current = String(++serial.current);
        const next = mode === "restore"
          ? await invoke<View>("restore_scan", { access: policy?.mode, folders: policy?.folders })
          : await invoke<View | null>("run_scan", {
              mode,
              access: policy?.mode,
              folders: policy?.folders,
              path: path ?? null,
              request: request.current,
              session: view?.session ?? 0,
              preserve: mode === "retry" ? [...picked].filter((p) => p !== path) : null,
            });
        if (!next) {
          pickerFocus.current = trigger?.isConnected
            ? trigger
            : document.getElementById("scan-title") ??
              shell.current?.querySelector<HTMLButtonElement>(".sidebar-toggle") ?? null;
          return;
        }
        if (mode === "mac" || mode === "restore") scannedAccess.current = policy;
        if (stayOnStart.current) previous.current = null;
        setHome(stayOnStart.current);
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
    });
  }
  // Wait for run_scan to release the native session before opening another picker.
  useEffect(() => {
    if (busy || !pendingSwitch.current) return;
    const next = pendingSwitch.current;
    pendingSwitch.current = null;
    if (message && message !== "Scan stopped.") return;
    const trigger = shell.current?.querySelector<HTMLButtonElement>(
      `.sources [data-source="${next}"]`,
    );
    scan(next, undefined, trigger?.offsetWidth ? trigger : undefined);
  }, [busy, message]);

  async function stop() {
    try {
      setStopping(true);
      await invoke("stop_scan", { request: request.current });
    } catch (error) {
      setStopping(false);
      setMessage(String(error));
    }
  }
  function choose(id: Source, trigger: HTMLButtonElement) {
    if (canNavigate) {
      setSidebar(false);
      if (id === "start" || id === "mac") {
        setScanHidden(id === "start");
        stayOnStart.current = id === "start";
        if (id === "start") requestAnimationFrame(() => document.getElementById("scan-title")?.focus());
      } else {
        setDestination(id);
      }
      return;
    }
    // Start only hides results. It does not replace the session being validated.
    if (inFlight.current && !(id === "start" && selectionQueue.current.length)) return;
    cancelFolder();
    setSidebar(false);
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
    {sources.map((item) => (
      <button
        key={item.id}
        className="source-button"
        data-source={item.id}
        title={item.name}
        aria-label={item.name}
        aria-current={source === item.id ? "page" : undefined}
        disabled={(busy && !canNavigate) || (bytes === null && item.id !== "start")}
        onClick={(event) => choose(item.id, event.currentTarget)}
      >
        <Icon name={item.icon} size={18} />
        <span>{item.name}</span>
      </button>
    ))}
    <button className="source-button" aria-label="Settings" title="Settings"
      onClick={() => { setSidebar(false); setSettings("edit"); }}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor"
        strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M2 5h3m4 0h7M2 13h7m4 0h3" />
        <circle cx="7" cy="5" r="2" /><circle cx="11" cy="13" r="2" />
      </svg>
      <span>Settings</span>
    </button>
  </>;
  const showingResults = view && !home && !scanning && !showReceipt;
  return (
    <>
      <div ref={shell} className={`shell${startVisible ? " home-shell" : ""}${isTauri() ? " native" : ""}${collapsed ? " collapsed" : ""}`}>
        <header className="toolbar">
          {startVisible && <button className="home-settings" onClick={() => setSettings("edit")}>
            Settings <img src={new URL("./icons/home-settings.svg", import.meta.url).href} alt="" />
          </button>}
          <button
            className="sidebar-toggle"
            onClick={() => setSidebar(true)}
            disabled={busy && !canNavigate}
          >
            <Icon name="menu" size={15} />
            Sidebar
          </button>
          <strong>SpaceGlance</strong>
        </header>
        <nav className="sources" aria-label="Sources">
          <button className="sidebar-collapse" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
            <Icon name="menu" size={16} />
          </button>
          {navigation}
        </nav>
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
            {scanning && (
              <ScanProgress
                hidden={scanHidden}
                source={scanSource}
                startup={startupScan}
                active={phase === "Scanning"}
                stopping={stopping}
                volume={scanVolume}
                progress={progress}
                onStop={stop}
              />
            )}
            {scanning && !scanHidden ? null : canceled ? (
              <section className="scan-screen">
                <h1>Scan canceled</h1>
                <p>No new results. Nothing was moved.</p>
                <div className="scan-actions">
                  <small>Start a new scan when ready.</small>
                  <button
                    className="primary"
                    onClick={(event) => choose(scanSource, event.currentTarget)}
                  >
                    Scan Again
                  </button>
                </div>
              </section>
            ) : !view || home || scanHidden ? (
              <Start
                access={access}
                history={savedScan}
                onRestore={() => scan("restore")}
                onScan={() => scan("mac")}
                scanningMac={scanHidden}
                busy={scanHidden ? stopping : busy || bytes === null}
                onChoose={choose}
                resume={!scanHidden && view ? (showReceipt ? "receipt" : "results") : undefined}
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
                {receipt && (
                  <button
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
                {!!view.unavailableRoots?.length && (
                  <div className="notice" role="status">
                    Some custom folders are unavailable. Choose them again to restore access.{" "}
                    <button onClick={() => setSettings("edit")}>Review Folders…</button>
                  </div>
                )}
                <Results
                  key={view.session}
                  view={view}
                  ascending={ascending}
                  onSort={() => {
                    const path = inspected ?? view.rows[0]?.path;
                    if (view.paging) { void changePage(0, path, !ascending); return; }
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
                  browseDisabled={busy || bytes === null}
                  picked={picked}
                  onToggle={toggle}
                  onBrowse={(path) => void browse({ path })}
                  backFolder={backVisit?.path}
                  onBack={() => backVisit && void browse({ path: backVisit.path, back: backVisit })}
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
                  onPage={view.paging ? changePage : setPage}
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
      {askRemember && !settings && !sidebar && !busy && view?.canSave && (
        <Sheet title="Remember your last scan?" closeLabel="Don’t Save" onClose={() => remember(false)}
          action={<button className="primary" onClick={() => remember(true)}>Remember Scan</button>}>
          <p>Browse your last Scan Mac results after reopening SpaceGlance. File names, paths and sizes stay on this Mac.</p>
          <small>Each new Mac scan replaces the last one. Change this in Settings.</small>
        </Sheet>
      )}
      {settings && (
        <ScanAccess history={savedScan} updateHistory={updateHistory} unavailable={view?.unavailableRoots ?? []} first={settings === "first"} onClose={() => setSettings(null)}
          onSave={(next) => {
            setSettings(null);
            if (JSON.stringify(next) !== JSON.stringify(access)) {
              setAskRemember(false);
              setAccess(next);
            }
            if (settings === "first") scan("mac", undefined, undefined, next);
          }} />
      )}
      {sidebar && (
        <Sheet
          title="Go to a source"
          closeLabel="Close"
          onClose={() => setSidebar(false)}
        >
          <nav aria-label="Choose a source">{navigation}</nav>
        </Sheet>
      )}
      {destination && (
        <Sheet
          title="Stop scanning your Mac?"
          closeLabel="Keep Scanning"
          onClose={() => setDestination(null)}
          action={
            <button className="primary" disabled={phase !== "Scanning"} onClick={() => {
              pendingSwitch.current = destination;
              setDestination(null);
              void stop();
            }}>
              Stop and Continue
            </button>
          }
        >
          <p>To {destination === "folder" ? "scan a folder" : "review an app"}, stop the current scan. Its progress will be lost.</p>
        </Sheet>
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
