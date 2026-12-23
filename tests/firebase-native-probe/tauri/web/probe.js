const { invoke } = window.__TAURI__.core;
const expectedSDKs = ["FirebaseAuth", "FirebaseFirestore", "FirebaseRemoteConfig", "GoogleSignIn"];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function run() {
  const status = await invoke("probe_status");
  check(JSON.stringify(status.sdks) === JSON.stringify(expectedSDKs), "SDK list differs");
  check(status.fixture === "locked" || status.fixture === "restored", "Unexpected fixture");
  const restored = status.fixture === "restored";
  check(status.session === (restored ? "signed_in" : "signed_out"), "Unexpected Swift session state");

  const result = await invoke("probe_operation").then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  check(
    restored ? result.value === "sample_complete" : result.error === "sign_in_required",
    "Unexpected native operation result",
  );
}

try {
  await run();
  await invoke("probe_finish", { error: null });
} catch (error) {
  await invoke("probe_finish", { error: String(error) });
}
