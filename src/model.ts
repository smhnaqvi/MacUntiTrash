export const ROWS_PER_PAGE = 100;
export interface VolumeStats {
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
  canSave?: boolean;
  paging?: { omitted?: string[]; page: number; count: number; total: number; leading: Row[]; positive: number; folders: boolean } | null;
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
    examined: number;
    seconds: number;
    allocated?: number;
    locations?: number | null;
  };
  note: string;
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
