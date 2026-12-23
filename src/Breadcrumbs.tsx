import { Fragment, useState } from "react";
import type { View } from "./model";
import Icon from "./Icon";
import Sheet from "./Sheet";

// At the top of a custom or limited scan the authorized root can be several
// levels below /. Never synthesize links for the skipped parents.
export function ancestors(view: View) {
  const { root, folder, scanRoots } = view;
  if (folder === root) return [];
  const boundary = root === "/" && scanRoots
    ? scanRoots.find(path => folder === path || folder.startsWith(path + "/"))
    : root;
  if (!boundary || (boundary !== "/" && folder !== boundary && !folder.startsWith(boundary + "/"))) return [];
  const parts = [root];
  if (root !== boundary) parts.push(boundary);
  let cursor = boundary;
  for (const name of folder.slice(boundary.length).split("/").filter(Boolean)) {
    cursor = (cursor === "/" ? "" : cursor) + "/" + name;
    parts.push(cursor);
  }
  return parts.slice(0, -1);
}

export default function Breadcrumbs({ view, disk, disabled, onBrowse, onReveal }: {
  view: View;
  disk: string;
  disabled: boolean;
  onBrowse: (path: string) => void;
  onReveal?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const paths = ancestors(view);
  const name = (path: string) => path === "/" ? disk : path.split("/").pop();
  const hidden = paths.slice(0, -2);
  const label = (path: string) => "Up to " + (path === "/" ? "/" : name(path));
  return (
    <div className="breadcrumbs" aria-label="Scan path">
      {hidden.length > 0 && <>
        <button className="nav-icon" aria-label="Show parent folders" title="Show parent folders" disabled={disabled}
          onClick={() => setExpanded(true)}><Icon name="more" size={16} /></button>
        <Icon name="right" size={14} />
      </>}
      {paths.slice(-2).map(path => (
        <Fragment key={path}>
          <button className="breadcrumb-parent" disabled={disabled} aria-label={label(path)} title={path}
            onClick={() => onBrowse(path)}><bdi>{name(path)}</bdi></button>
          <Icon name="right" size={14} />
        </Fragment>
      ))}
      {onReveal ? <button className="breadcrumb-current" title={view.folder} aria-label="Show current location in Finder" disabled={disabled}
        onClick={onReveal}><bdi>{name(view.folder)}</bdi></button>
        : <strong title={view.folder}><bdi>{name(view.folder)}</bdi></strong>}
      {expanded && (
        <Sheet title="Parent folders" closeLabel="Cancel" onClose={() => setExpanded(false)}>
          {hidden.map(path => <button key={path} disabled={disabled} className="path"
            onClick={() => { setExpanded(false); onBrowse(path); }}>{path === "/" ? disk : path}</button>)}
        </Sheet>
      )}
    </div>
  );
}
