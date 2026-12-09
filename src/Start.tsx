interface StartProps {
  busy: boolean;
  onFolder: () => void;
  onApp: () => void;
}

const brandIcon = new URL("../src-tauri/icons/128x128@2x.png", import.meta.url).href;

export default function Start({ busy, onFolder, onApp }: StartProps) {
  return (
    <section className="start" aria-labelledby="start-title">
      <div className="start-content">
        <img className="start-icon" src={brandIcon} alt="" width="90" height="90" />
        <h1 id="start-title">Find what’s taking up space.</h1>
        <p>Choose a folder to compare its contents and review what you might move to Trash.</p>
        <button className="primary start-choose" onClick={onFolder} disabled={busy}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 8V6.5A1.5 1.5 0 0 1 4.5 5h4.8l2.2 2.5h8A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5V8Z" />
            <path d="M3 9h18" />
          </svg>
          Choose folder…
        </button>
        <button className="start-app" onClick={onApp} disabled={busy}
          aria-labelledby="start-app-label" aria-describedby="start-app-hint">
          <span className="start-app-copy">
            <strong id="start-app-label">Review an application…</strong>
            <span id="start-app-hint">Check its bundle and related Library files.</span>
          </span>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 3.5 4.5 4.5L6 12.5" />
          </svg>
        </button>
      </div>
    </section>
  );
}
