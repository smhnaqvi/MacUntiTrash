import Icon from "./Icon";
import { size, skippedInRow } from "./model";
import type { Row } from "./model";

export function FolderHeading({ row }: { row: Row }) {
  return (
    <header className="folder-heading">
      <Icon name="folder" size={24} />
      <div>
        <h2 dir="auto" title={row.name}>
          {row.name}
        </h2>
        <input
          className="folder-path"
          aria-label="Folder path"
          title={row.path}
          dir="auto"
          value={row.path}
          readOnly
        />
      </div>
    </header>
  );
}

export function FolderFacts({ row }: { row: Row }) {
  const skips = skippedInRow(row);
  return (
    <dl className="folder-facts">
      <div>
        <dt>Measured storage</dt>
        <dd>
          <strong className="folder-size">
            {skips > 0 && row.bytes === 0
              ? "Unavailable"
              : size(row.bytes) + " allocated"}
          </strong>
          {(row.bytes > 0 || !skips) && (
            <p>Separate items can share allocated blocks.</p>
          )}
        </dd>
      </div>
      <div>
        <dt>Scan coverage</dt>
        <dd>
          {skips > 0 ? (
            <>
              <strong className="folder-skips">
                <Icon name="warning" size={15} />
                {skips.toLocaleString("en-US")}{" "}
                {skips === 1 ? "entry" : "entries"} skipped
              </strong>
              <p>
                {row.bytes > 0
                  ? "The size covers only entries this scan could measure."
                  : "This scan measured no allocated bytes in the entries it could inspect."}
              </p>
            </>
          ) : row.skippedLinks === undefined ? (
            "Measured accessible entries."
          ) : (
            "No entries skipped in this folder."
          )}
        </dd>
      </div>
    </dl>
  );
}
