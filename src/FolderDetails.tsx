import Icon from "./Icon";
import { size, skippedInRow } from "./model";
import type { Row } from "./model";

export function FolderHeading({ row }: { row: Row }) {
  return (
    <header className="folder-heading">
      <Icon name="folder" size={32} />
      <div>
        <h2 dir="auto" title={row.name}>{row.name}</h2>
        <input
          className="folder-path"
          aria-label="Folder path"
          title={row.path}
          dir="ltr"
          value={row.path}
          onFocus={event => event.currentTarget.select()}
          readOnly
        />
      </div>
    </header>
  );
}

export function FolderFacts({ row, parent, portion }: {
  row: Row;
  parent: string;
  portion?: string;
}) {
  const skips = skippedInRow(row);
  const unavailable = skips > 0 && row.bytes === 0;
  return (
    <>
      <dl className="folder-facts">
        <div>
          <dt>Measured storage</dt>
          <dd className="folder-size">{unavailable ? "Unavailable" : size(row.bytes) + " allocated"}</dd>
        </div>
        {portion && !unavailable && <div>
          <dt>Share of <bdi title={parent}>{parent}</bdi></dt>
          <dd className="folder-share">{portion}</dd>
        </div>}
      </dl>
      {skips > 0 ? (
        <p className="folder-skips">
          <Icon name="warning" size={15} />
          {skips.toLocaleString("en-US")} {skips === 1 ? "entry" : "entries"} skipped
          {!unavailable && " · Size excludes skipped entries."}
        </p>
      ) : <p>{row.skippedLinks === undefined ? "Measured accessible entries." : "No entries skipped in this folder."}</p>}
      {!row.selectable && <p>This folder is read-only in SpaceGlance. Review it in Finder.</p>}
    </>
  );
}
