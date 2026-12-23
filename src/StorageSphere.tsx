import { memo, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { particles } from "./particles";

export default memo(function StorageSphere({
  free,
  scanning,
  open,
  ambient = false,
  label = false,
}: {
  free?: number;
  scanning: boolean;
  ambient?: boolean;
  label?: boolean;
  open?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const running = useRef(scanning);
  useLayoutEffect(() => { running.current = scanning; }, [scanning]);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    let release = particles(node, running);
    function lost(event: Event) {
      event.preventDefault();
      release?.();
      release = undefined;
    }
    const restore = () => { release = particles(node, running); };
    node.addEventListener("webglcontextlost", lost);
    node.addEventListener("webglcontextrestored", restore);
    return () => {
      node.removeEventListener("webglcontextlost", lost);
      node.removeEventListener("webglcontextrestored", restore);
      release?.();
    };
  }, []);

  if (free !== undefined) free = Math.min(1, Math.max(0, free));

  // Invert the spherical cap volume fraction h²(3 − 2h), h in diameters.
  const h =
    free === undefined ? 0 : 0.5 - Math.sin(Math.asin(1 - 2 * free) / 3);
  const y = h * 100;
  const available =
    free === undefined
      ? ""
      : (free > 0 && free < 0.001
          ? "<0.1"
          : free < 1 && free > 0.999
            ? ">99.9"
            : +(free * 100).toFixed(1)) + "% available";
  return (
    <div
      className="home-sphere"
      style={
        {
          "--level": h * 100 + "%",
          "--span": 200 * Math.sqrt(h * (1 - h)) + "%",
        } as CSSProperties
      }
    >
      <div className="home-glass">
        <div className="home-liquid" hidden={!ambient && free === undefined}>
          <canvas ref={canvas} aria-hidden="true" />
        </div>
        {free !== undefined && <div className="home-surface" />}
        {open && (
          <button
            aria-label="View Last Scan"
            title="View Last Scan"
            onClick={open}
          />
        )}
      </div>
      {label && available && (
        <>
          <strong>{available}</strong>
          <svg className="home-leader" viewBox="0 0 100 100" aria-hidden="true">
            <path
              d={`M54 ${y} L63 -7 H66`}
              stroke="currentColor"
              strokeWidth=".34"
              fill="none"
            />
            <circle cx="54" cy={y} r=".75" fill="currentColor" />
          </svg>
        </>
      )}
    </div>
  );
});
