import { useLayoutEffect, useRef, useState } from "react";
import { singleLinePath, size } from "./model";

export interface ScanGroup {
  path: string;
  allocated: number;
}

const settleDelay = 800;
const readingDuration = 4600;
const dissolveDuration = 420;

export default function ScanFolder({ group, stopping, clearGlass }: {
  group: ScanGroup | null;
  stopping: boolean;
  clearGlass: boolean;
}) {
  const path = group?.path;
  const shownPaths = useRef<string[]>([]);
  const [reading, setReading] = useState<{ path: string; dissolving: boolean } | null>(null);
  const readingPath = reading?.path;

  useLayoutEffect(() => {
    const folder = path?.replace(/\/+$/, "");
    if (folder) {
      shownPaths.current = shownPaths.current.filter(shown => folder === shown || folder.startsWith(shown + "/"));
    }
    const alreadyShown = folder !== undefined && shownPaths.current.includes(folder);
    setReading(current => current?.path === path && (!stopping || alreadyShown) ? current : null);
    if (!path || stopping || alreadyShown) return;
    const show = window.setTimeout(() => setReading({ path, dissolving: false }), settleDelay);
    return () => window.clearTimeout(show);
  }, [path, stopping]);

  useLayoutEffect(() => {
    if (!readingPath || readingPath !== path || stopping) return;
    const folder = readingPath.replace(/\/+$/, "");
    if (!shownPaths.current.includes(folder)) shownPaths.current.push(folder);
    const dissolve = window.setTimeout(() => {
      setReading(current => current?.path === readingPath ? { ...current, dissolving: true } : current);
    }, readingDuration - dissolveDuration);
    const hide = window.setTimeout(() => {
      setReading(current => current?.path === readingPath ? null : current);
    }, readingDuration);
    return () => {
      window.clearTimeout(dissolve);
      window.clearTimeout(hide);
    };
    // Cancellation only hides a committed reading and does not restart its lifetime.
  }, [readingPath]);

  if (!group || !reading || reading.path !== group.path) return null;
  const folder = group.path.replace(/\/+$/, "");
  const name = folder.slice(folder.lastIndexOf("/") + 1);
  const displayName = singleLinePath(name).replace(/^ +/, spaces => {
    const onlySpaces = spaces.length === name.length;
    if (spaces.length >= 8) return `␠×${spaces.length}${onlySpaces ? "" : " "}`;
    return onlySpaces ? "␠".repeat(spaces.length) : spaces;
  });

  return (
    <div className="scan-folder-stage" aria-hidden="true" data-stopping={stopping || undefined}>
      <div className="scan-folder" data-dissolving={reading.dissolving || undefined}
        data-clear-glass={clearGlass || undefined}>
        <span className="scan-folder-label">
          <svg viewBox="0 0 18 16">
            <path fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.45"
              d="M1.5 13.5v-11h5L9 5h7.5v8.5z" />
          </svg>
          <bdi dir="auto">{displayName}</bdi>
        </span>
        <strong className="scan-folder-size">{size(group.allocated)}</strong>
      </div>
    </div>
  );
}
