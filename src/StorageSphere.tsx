import { useEffect, useRef, type CSSProperties } from "react";
import { particles } from "./particles";

export default function StorageSphere({
  free,
  scanning,
  open,
  ambient = false,
  calm = false,
}: {
  free?: number;
  scanning: boolean;
  ambient?: boolean;
  calm?: boolean;
  open?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const filled = ambient || free !== undefined;
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    let release = particles(node, scanning, calm);
    function lost(event: Event) {
      event.preventDefault();
      release?.();
      release = undefined;
    }
    const restore = () => { release = particles(node, scanning, calm); };
    node.addEventListener("webglcontextlost", lost);
    node.addEventListener("webglcontextrestored", restore);
    return () => {
      node.removeEventListener("webglcontextlost", lost);
      node.removeEventListener("webglcontextrestored", restore);
      release?.();
    };
  }, [scanning, filled, calm]);

  if (free !== undefined) free = Math.min(1, Math.max(0, free));

  // Invert the spherical cap volume fraction h²(3 − 2h), h in diameters.
  const h =
    free === undefined ? 0 : 0.5 - Math.sin(Math.asin(1 - 2 * free) / 3);
  const y = 6.5 + 87 * h;
  const label =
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
        {filled && (
          <>
            <div className="home-liquid">
              <canvas ref={canvas} aria-hidden="true" />
            </div>
            <div className="home-surface" />
          </>
        )}
        {open && (
          <button
            aria-label="View Last Scan"
            title="View Last Scan"
            onClick={open}
          />
        )}
      </div>
      {label && (
        <>
          <strong>{label}</strong>
          <svg className="home-leader" viewBox="0 0 100 100" aria-hidden="true">
            <path
              d={`M54 ${y} L61 0 H64`}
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
}
