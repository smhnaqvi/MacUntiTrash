interface StartProps {
  busy: boolean;
  scanning: boolean;
  onScan: () => void;
}

export default function Start({ busy, scanning, onScan }: StartProps) {
  return (
    <section className="start" aria-labelledby="scan-title">
      <h1 id="scan-title">Analyze your storage</h1>
      <button
        className={scanning ? "primary start-scan is-scanning" : "primary start-scan"}
        onClick={onScan}
        disabled={busy}
        aria-describedby="scan-scope"
      >
        <span className="scan-symbol" aria-hidden="true"><span /></span>
        {scanning ? "Scanning" : "Scan"}
      </button>
      <p id="scan-scope">Find the files and folders taking up space on your startup disk.</p>
    </section>
  );
}
