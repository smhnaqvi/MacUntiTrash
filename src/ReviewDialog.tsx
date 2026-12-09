import { useLayoutEffect, useRef } from "react";
import type { Row } from "./model";
import { size } from "./model";

interface Props {
  rows: Row[];
  bytes: number;
  onCancel: () => void;
  onMove: () => void;
}

export default function ReviewDialog({ rows, bytes, onCancel, onMove }: Props) {
  const panel = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const sensitive = rows.filter((row) => row.sensitive).length;
  useLayoutEffect(() => {
    cancel.current?.focus();
    const containFocus = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target)
      ) {
        cancel.current?.focus();
      }
    };
    document.addEventListener("focusin", containFocus);
    return () => document.removeEventListener("focusin", containFocus);
  }, []);

  return (
    <div className="backdrop">
      <section
        ref={panel}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-effect"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key !== "Tab") return;
          const controls = panel.current?.querySelectorAll<HTMLElement>(
            "button:enabled, [tabindex='0']",
          );
          if (!controls?.length) return;
          const first = controls[0],
            last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <h2 id="confirm-title">
          Move {rows.length} {rows.length === 1 ? "item" : "items"} to Trash?
        </h2>
        <p id="confirm-effect">
          <strong>{size(bytes)}</strong> selected. Space usually becomes
          available after you empty Trash.
        </p>
        {sensitive > 0 && (
          <p className="personal-caution">
            Check your files before moving. {sensitive} selected{" "}
            {sensitive === 1 ? "item may" : "items may"} contain personal data
            or settings.
          </p>
        )}
        <ul tabIndex={0} aria-label="Items to move to Trash">
          {rows.map((row) => (
            <li key={row.path}>
              <div className="review-item-title">
                <strong dir="auto">{row.name}</strong>
                <span>{size(row.bytes)}</span>
              </div>
              <div className="path" dir="ltr">
                {row.path}
              </div>
              <div>{row.reason}</div>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button ref={cancel} onClick={onCancel}>
            Cancel
          </button>
          <button className="danger" onClick={onMove}>
            Move to Trash
          </button>
        </div>
      </section>
    </div>
  );
}
