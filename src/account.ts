import { invoke } from "@tauri-apps/api/core";

export type Provider = "apple" | "google";
export type AccountAction = Provider | "restore" | "status" | "signOut" | "delete" | "alertsOn" | "alertsOff";
export type Account = {
  signedIn: boolean;
  provider?: Provider;
  message?: string;
  latestVersion?: string;
  releaseAlerts?: "off" | "pending" | "on" | "denied" | "retry" | "failed";
  error?: "offline" | "cancelled" | "unavailable" | "conflict" | "failed" | "deletionPending";
};

// Deduplicate startup in React Strict Mode. A status poll must never race
// an explicit action or restore a previous session after sign-out.
export class Session {
  private active?: { action: AccountAction; result: Promise<Account> };
  private current: Account = { signedIn: false };
  private listeners = new Set<(next: Account) => void>();
  constructor(private readonly request = (action: AccountAction) => invoke<Account>("account", { action })) {}

  subscribe(listener: (next: Account) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async run(action: AccountAction): Promise<Account> {
    const pending = this.active;
    if (pending) {
      if (pending.action !== "status" || action === "status") return pending.result;
      const before = await pending.result;
      if (!before.signedIn && (action === "delete" || action === "signOut")) return before;
      return this.run(action);
    }
    const result = this.perform(action);
    this.active = { action, result };
    return result;
  }

  private async perform(action: AccountAction): Promise<Account> {
    try {
      const response = await Promise.resolve().then(() => this.request(action));
      this.current = response?.signedIn === true && (response.provider === "google" || response.provider === "apple")
        ? response : { signedIn: false, error: response?.error };
    } catch {
      this.current = { signedIn: false, error: "unavailable" };
    } finally {
      this.active = undefined;
    }
    for (const listener of this.listeners) listener(this.current);
    return this.current;
  }
}

export const session = new Session();
