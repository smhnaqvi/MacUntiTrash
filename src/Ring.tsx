import type { ReactNode } from "react";

const ticks = Array.from({ length: 120 }, (_, index) => (
  <path key={index} transform={`rotate(${index * 3} 225 225)`}
    d={index % 5 ? "M225 -12v4" : "M225 -12v12"}
    stroke={index % 5 ? "#94a6bb" : "var(--muted)"} strokeWidth={index % 5 ? .9 : 1.4} />
));

export interface Sector {
  key: string;
  fraction: number;
  color: string;
  selected?: boolean;
  select?: () => void;
  preview?: (active: boolean) => void;
}

// The corresponding rows provide the keyboard and VoiceOver actions.
export default function Ring({ sectors, caption, progress, previewing, children }: {
  sectors: Sector[];
  caption: ReactNode;
  progress?: { handled: number; total: number } | null;
  previewing?: boolean;
  children?: ReactNode;
}) {
  let start = 0;
  const active = previewing && sectors.some(sector => sector.selected);
  let middle = 0;
  return (
    <figure className="ring-layer">
      {!!sectors.length && (
        <div className="dial ring" role={progress !== undefined ? "progressbar" : undefined}
          aria-label={progress !== undefined ? "Locations handled" : undefined}
          aria-valuemax={progress?.total} aria-valuenow={progress?.handled}>
          <svg viewBox="0 0 450 450" aria-hidden="true" className={active ? "spotlight" : undefined}>
            {ticks}
            {progress !== undefined && <circle cx="225" cy="225" r="216" strokeWidth="18" stroke="#d1dbe7" fill="none" />}
            {sectors.map(({ key, fraction, color, selected, select, preview }) => {
              const angle = start * 360 - 90;
              if (selected) middle = (start + fraction / 2) * 360;
              start += fraction;
              const percent = Math.min(100, Math.max(0, fraction * 100));
              return (
                <circle key={key} cx="225" cy="225" r="216"
                  className={progress === null ? "indeterminate" : selected ? "chosen" : undefined}
                  transform={`rotate(${angle} 225 225)`} pathLength="100"
                  fill="none" stroke={color} strokeWidth={selected ? active ? 34 : 23 : 18}
                  strokeDasharray={`${percent} ${100 - percent}`}
                  pointerEvents={select ? "visiblePainted" : "none"}
                  onMouseEnter={() => preview?.(true)} onMouseLeave={() => preview?.(false)}
                  onClick={select} />
              );
            })}
            {active && <g className="arc-marker" transform={`rotate(${middle} 225 225)`} pointerEvents="none">
              <circle cx="225" cy="9" r="10" fill="white" stroke="var(--ink)" strokeWidth="2" />
              <circle cx="225" cy="9" r="5" fill="var(--ink)" />
            </g>}
          </svg>
          {children}
        </div>
      )}
      <figcaption>{caption}</figcaption>
    </figure>
  );
}
