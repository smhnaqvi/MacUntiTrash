import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { session } from "./account";
import type { Account, AccountAction } from "./account";
import Sheet from "./Sheet";
import { gsap, useMotion } from "./motion";
import "./account.css";

const problems = {
  offline: "Go online to sign in.",
  conflict: "Use your original sign-in method.",
  unavailable: "Sign-in unavailable. Check for updates.",
  cancelled: "",
  failed: "Sign-in didn’t finish.",
  deletionPending: "Go online to finish deletion.",
};

const Context = createContext<{
  account: Account;
  run: (action: AccountAction) => void;
} | null>(null);

function Details({ page, close }: {page: "Privacy" | "Help"; close: () => void}) {
  return <Sheet className="login-details" title={page} onClose={close} closeLabel="Done">
    {page === "Privacy" ? <>
      <p>Files and scans stay on this Mac.</p>
      <p>Firebase stores your user ID, Apple or Google account details, app version and last active time. It uses an installation ID for notices and updates.</p>
      <p>Manage your account and scan history separately in Settings.</p>
    </> : <>
      <p>Sign in online with Apple or Google. Use the same provider next time.</p>
      <p>Once signed in, you can scan offline.</p>
    </>}
  </Sheet>;
}

export function AccountSettings({ onDelete, disabled }: {onDelete?: () => void; disabled: boolean}) {
  const context = useContext(Context);
  if (!context) return null;
  return <fieldset className="account-controls" disabled={disabled}>
    <legend>Account</legend>
    <p>Signed in with {context.account.provider === "apple" ? "Apple" : "Google"}</p>
    <button type="button" onClick={() => context.run("signOut")}>Sign Out</button>
    {onDelete && <button type="button" className="delete-account" onClick={onDelete}>Delete Account…</button>}
  </fieldset>;
}

export function ReleaseAlerts({ disabled }: {disabled: boolean}) {
  const context = useContext(Context);
  const status = context?.account.releaseAlerts;
  if (!context || !status) return null;
  const enabled = status === "on" || status === "pending" || status === "retry";
  return <fieldset className="history-settings" disabled={disabled}>
    <legend>Notifications</legend>
    <label><input type="checkbox" checked={enabled} aria-describedby="release-status"
      onFocus={event => event.currentTarget.closest("fieldset")?.scrollIntoView({ block: "nearest" })}
      onChange={event => context.run(event.target.checked ? "alertsOn" : "alertsOff")} />
      Notify me on this Mac when a new version is available</label>
    <small id="release-status" role="status">{
      status === "denied" ? "Allow SpaceGlance in System Settings → Notifications, then try again."
        : status === "pending" ? "Setting up notifications…"
        : status === "retry" ? "Not connected. We’ll retry when you’re online or reopen the app."
        : status === "failed" ? "Couldn’t request notifications. Try again."
        : status === "on" ? "On for this Mac. Turn off anytime, even before saving other settings."
        : "Applies immediately. Uses Firebase to send update alerts to this Mac."
    }</small>
  </fieldset>;
}

export function ConfirmDeletion({ cancel }: {cancel: () => void}) {
  const context = useContext(Context);
  if (!context) return null;
  return <Sheet title="Delete account?" closeLabel="Cancel" onClose={cancel}
    action={<button className="danger" onClick={() => context.run("delete")}>Delete Account</button>}>
    <p>Your account and cloud profile will be permanently deleted. Files and saved scans stay on this Mac.</p>
    <p>This closes the current scan. Sign in again to confirm.</p>
  </Sheet>;
}

const noticeKey = "spaceglance.dismissedNotice";
let dismissed = "";
try { dismissed = localStorage.getItem(noticeKey) || ""; } catch { /* Memory only. */ }

export function Notice() {
  const context = useContext(Context);
  const [hidden, setHidden] = useState(dismissed);
  if (!context) return null;
  const { message, latestVersion } = context.account;
  const text = message || (latestVersion ? "SpaceGlance " + latestVersion + " is available." : "");
  const visible = text && hidden !== text;
  return <div className={visible ? "account-notice" : undefined}>
    <span role="status" aria-atomic="true" dir="auto">{visible ? text : ""}</span>
    {visible && <button onClick={() => {
      dismissed = text;
      setHidden(text);
      try { localStorage.setItem(noticeKey, text); } catch { /* Still dismissed in memory. */ }
    }}>Dismiss</button>}
  </div>;
}

export default function AccountView({ children }: {children: ReactNode}) {
  const [account, setAccount] = useState<Account>();
  const [busy, setBusy] = useState<AccountAction>();
  const [last, setLast] = useState<"apple" | "google" | "restore">("restore");
  const [info, setInfo] = useState<"Privacy" | "Help">();
  const [feedback, setFeedback] = useState("");
  const providers = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<AccountAction>();
  const login = useRef<HTMLElement>(null);
  const shownLogin = useRef(false);
  const showingLogin = !!account && !account.signedIn && busy !== "signOut" && busy !== "delete";

  useMotion(login, [showingLogin], root => {
    if (shownLogin.current || account?.error) return;
    const intro = gsap.timeline({
      defaults: { duration: 0.32, ease: "power2.out", clearProps: "opacity,transform" },
    });
    intro
      .from(".login-icon", {
        opacity: 0.35, scale: 0.9, y: 14, transformPerspective: 420,
        rotationX: 16, rotationY: -23, duration: 0.62, ease: "power1.out",
        boxShadow: "8px 14px 22px -6px rgba(0, 12, 42, 0.38), 0 0 36px 5px rgba(36, 139, 255, 0.22)",
        clearProps: "opacity,transform,boxShadow",
      }, 0)
      .fromTo(".login-sheen", { x: 0, xPercent: -100 }, {
        x: 0, xPercent: 100, duration: 0.52, ease: "sine.inOut",
      }, 0.06)
      .addLabel("logoSettled")
      .from("h1", { opacity: 0, y: 7 }, "logoSettled")
      .from(".login-intro", { opacity: 0, y: 5 }, "logoSettled+=0.07")
      // Keep hit targets stationary when pointerdown finishes the intro.
      .from(".providers", { opacity: 0 }, "logoSettled+=0.16")
      .from(".login-links", { opacity: 0 }, "logoSettled+=0.25");
    const finish = () => { intro.progress(1); };
    root.addEventListener("pointerdown", finish, true);
    root.addEventListener("focusin", finish);
    return () => {
      root.removeEventListener("pointerdown", finish, true);
      root.removeEventListener("focusin", finish);
    };
  });
  useEffect(() => {
    // Count static first views too, including Reduce Motion and restore errors.
    if (showingLogin) shownLogin.current = true;
  }, [showingLogin]);

  useEffect(() => {
    const unsubscribe = session.subscribe(setAccount);
    void session.run("restore");
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (!account?.signedIn || busy) return;
    const poll = () => { void session.run("status"); };
    const interval = setInterval(poll, 3000);
    window.addEventListener("focus", poll);
    return () => { clearInterval(interval); window.removeEventListener("focus", poll); };
  }, [account?.signedIn, busy]);
  useEffect(() => {
    if (busy || info || !focusAfter.current) return;
    const target = focusAfter.current;
    focusAfter.current = undefined;
    if (account?.signedIn && !document.querySelector("dialog[open]")) {
      document.getElementById("scan-title")?.focus();
    } else {
      const buttons = providers.current;
      (buttons?.querySelector<HTMLButtonElement>("." + target) ?? buttons?.querySelector("button"))?.focus();
    }
  }, [busy, info, account?.signedIn]);

  async function run(action: AccountAction) {
    if (busy) return;
    setBusy(action);
    setLast(action === "apple" || action === "google" ? action : "restore");
    setFeedback("");
    const next = await session.run(action);
    if (action === "delete" && next.signedIn) {
      setFeedback(next.error === "cancelled" ? "Deletion cancelled."
        : "Account not deleted. Retry in Settings.");
    } else if (action === "delete" && !next.error && !next.signedIn) {
      setFeedback("Your account was deleted.");
    }
    focusAfter.current = action;
    setInfo(undefined);
    setBusy(undefined);
  }

  // Rust retires the scan before deletion or sign-out. Never reuse the old
  // view, even if reauthentication is cancelled and the user stays signed in.
  if (!account || busy === "signOut" || busy === "delete") {
    return <main className="login" role="status">
      {!account ? "Checking your session…" : busy === "delete" ? "Completing account deletion…" : "Signing out…"}
    </main>;
  }
  if (account.signedIn) return <Context.Provider value={{ account, run }}>
    {children}
    {feedback && <Sheet title="Account" closeLabel="Done" onClose={() => {
      setFeedback("");
      requestAnimationFrame(() => document.getElementById("scan-title")?.focus());
    }}>
      <p role="status">{feedback}</p>
    </Sheet>}
  </Context.Provider>;

  const pending = account.error === "deletionPending";
  const error = account.error && problems[account.error];
  const provider = busy === "google" ? "Google" : "Apple";
  return <main className="login" aria-labelledby="login-title">
    <section ref={login} className="login-inner">
      <div className="login-icon" aria-hidden="true">
        <img width="94" height="94" src={new URL("../src-tauri/icons/128x128@2x.png", import.meta.url).href} alt=""/>
        <span className="login-sheen" />
      </div>
      <h1 id="login-title">{pending ? "Deletion pending" : "Sign in to SpaceGlance"}</h1>
      <p className="login-intro">{pending ? problems.deletionPending : "Your files and scans stay on this Mac."}</p>
      <div className="providers" ref={providers}>
        {pending ? <button className="danger" onClick={() => run("delete")}>Resume Deletion</button> : <>
          <button className="apple" disabled={!!busy} onClick={() => run("apple")}><span aria-hidden="true"></span>Continue with Apple</button>
          <button className="google" disabled={!!busy} onClick={() => run("google")}><img width="19" height="19" src={new URL("./icons/google.png", import.meta.url).href} alt=""/>Continue with Google</button>
        </>}
      </div>
      <div className="login-status" data-error={!!error && !busy} role="status" aria-atomic="true">
        {busy ? busy === "restore" ? "Checking your session…" : "Waiting for " + provider + "…" :
          error && !pending ? <><span>{error}</span>{account.error !== "conflict" &&
            <button className="flat" onClick={() => run(last)}>Try Again</button>}</> : feedback}
      </div>
      <div className="login-links">
        <button className="flat" onClick={() => setInfo("Privacy")}>Privacy</button>
        <button className="flat" onClick={() => setInfo("Help")}>Help</button>
      </div>
      {info && <Details page={info} close={() => setInfo(undefined)}/>}
    </section>
  </main>;
}
