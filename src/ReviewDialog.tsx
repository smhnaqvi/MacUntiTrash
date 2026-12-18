import type { Row } from "./model";
import { size } from "./model";
import Sheet from "./Sheet";
import Icon from "./Icon";

export default function ReviewDialog({
  rows,
  bytes,
  onCancel,
  onMove,
}: {
  rows: Row[];
  bytes: number;
  onCancel: () => void;
  onMove: () => void;
}) {
  const noun = rows.every((row) => row.category === "File") ? "file" : "item";
  return (
    <Sheet
      className="review-sheet"
      title={`Move ${rows.length} ${noun}${rows.length === 1 ? "" : "s"} to Trash?`}
      closeLabel="Cancel"
      onClose={onCancel}
      action={
        <button className="danger" onClick={onMove}>
          Move to Trash
        </button>
      }
    >
      <div className="review-summary">
        <strong>{size(bytes)} allocated</strong>
        <p>Moving to Trash does not free space immediately. The amount reclaimed can vary.</p>
        {rows.some((row) => row.sensitive) && (
          <p className="warning">Check the originals. Selected items may contain personal files or settings.</p>
        )}
      </div>
      <ul className="sheet-list" aria-label="Selected items">
        {rows.map((row) => (
          <li key={row.path}>
            <Icon
              name={
                row.browse
                  ? "folder"
                  : row.category === "Application"
                    ? "app"
                    : "file"
              }
              size={19}
            />
            <div className="row-copy">
              <div className="review-label">
                <strong dir="auto">{row.name}</strong>
                <span className="item-bytes">{size(row.bytes)}</span>
              </div>
              <span className="path">{row.path}</span>
              <small>{row.reason}</small>
            </div>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
