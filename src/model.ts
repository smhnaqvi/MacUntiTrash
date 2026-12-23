export const ROWS_PER_PAGE = 100;
export interface VolumeStats {
  name?: string;
  total: number;
  used: number;
  available: number;
}
export interface Row {
  path: string;
  name: string;
  bytes: number;
  category: string;
  reason: string;
  browse: boolean;
  selectable: boolean;
  partial: number;
  skippedLinks?: number;
  sensitive: boolean;
}
export function skippedInRow(row: Row) {
  return row.partial + (row.browse ? (row.skippedLinks ?? 0) : 0);
}
export interface FileTypeCategory {
  label: string;
  bytes: number;
  count: number;
  items: { path: string; bytes: number }[];
}
export interface FileTypesPosition {
  label: string | null;
  page: number;
}
export interface View {
  savedAt?: number;
  capturedAt?: number;
  canSave?: boolean;
  paging?: { omitted?: string[]; page: number; count: number; visibleCount: number; total: number; leading: Row[]; positive: number; folders: boolean } | null;
  session: number;
  root: string;
  unavailableRoots?: string[];
  scanRoots?: string[] | null;
  accessLabel?: string;
  folder: string;
  app: string | null;
  appIcon?: string;
  bundlePresent: boolean;
  library: string | null;
  rows: Row[];
  fileTypes?: FileTypeCategory[] | null;
  skipped: number;
  links: number;
  omitted: string[];
  selectedBytes?: number;
  refreshListingChanged?: boolean;
  typeFocusValid?: boolean;
  volume?: VolumeStats | null;
  scanSummary?: {
    completedAt?: number;
    examined: number;
    seconds: number;
    allocated?: number;
    locations?: number | null;
  };
  note: string;
}
export function tinyAllocation(bytes: number, total: number) {
  return bytes > 0 && bytes * 1000 < total;
}

// Native paging retains one path. Local lists can keep every explicitly
// opened row in place, independently of checkbox state.
export type Revealed = string | ReadonlySet<string> | null;

// Remote Scan Mac pages have already been filtered before pagination.
// For local lists keep the full snapshot for the ring, coverage and review.
export function allocationRows(
  view: View, revealed: Revealed, picked: ReadonlySet<string>, failures: ReadonlyMap<string, string>,
  ascending = false,
) {
  if (view.paging || view.app) return view.rows;
  const total = view.rows.reduce((sum, row) => sum + row.bytes, 0);
  const rows = view.rows.filter(row => !tinyAllocation(row.bytes, total) ||
    (typeof revealed === "string" ? row.path === revealed : revealed?.has(row.path)) ||
    picked.has(row.path) || failures.has(row.path));
  return ascending ? rows.sort((a, b) => a.bytes - b.bytes) : rows;
}

export interface Receipt {
  count: number;
  bytes: number;
  results: {
    path: string;
    bytes: number;
    error: string | null;
    inPlace: boolean;
  }[];
}
export function singleLinePath(path: string) {
  return path.replace(/\r\n|[\r\n\u2028\u2029]/g, "⏎");
}

export function size(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = Math.min(
    units.length - 1,
    Math.max(0, Math.floor(Math.log2(bytes || 1) / 10)),
  );
  return (
    (bytes / 1024 ** unit).toLocaleString("en-US", {
      maximumFractionDigits: 1,
    }) +
    " " +
    units[unit]
  );
}

export function elapsedTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return minutes + ":" + String(seconds % 60).padStart(2, "0");
}
