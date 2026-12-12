import Icon from "./Icon";

export const sources = [
  { id: "start", name: "Start", icon: "house" },
  { id: "mac", name: "Scan Mac", icon: "drive" },
  { id: "folder", name: "Scan a Folder", icon: "folder" },
  { id: "app", name: "Review an App", icon: "app" },
] as const;
export type Source = (typeof sources)[number]["id"];

export default function Start({
  busy,
  onChoose,
}: {
  busy: boolean;
  onChoose: (source: Source) => void;
}) {
  const choices = [
    {
      ...sources[2],
      action: "Choose Folder…",
      summary: "Choose a folder and see what takes up space inside it.",
    },
    {
      ...sources[1],
      action: "Start Scan",
      summary: "Explore storage in a read-only scan of accessible locations.",
    },
    {
      ...sources[3],
      action: "Review App",
      summary:
        "Inspect an app bundle and optionally choose its Library separately.",
    },
  ];
  return (
    <section className="start" aria-labelledby="scan-title">
      <h1 id="scan-title" tabIndex={-1}>
        What would you like to inspect?
      </h1>
      <p>
        SpaceGlance reads the locations you choose or can access. Nothing moves
        without review.
      </p>
      {choices.map(({ id, name, icon, action, summary }) => (
        <div className="choice-line" key={id}>
          <button
            className="choice"
            disabled={busy}
            onClick={() => onChoose(id)}
          >
            <Icon name={icon} size={19} />
            <span className="row-copy">
              <strong>{name}</strong>
              <small>{summary}</small>
            </span>
            <span className="action-label">{action}</span>
            <Icon name="right" size={15} />
          </button>
        </div>
      ))}
    </section>
  );
}
