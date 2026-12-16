import { doesUrlMatchRpId, evaluateWebAuthnSecureOrigin } from "../shared/passkeys.js";
import type {
  CdpWebAuthnCredentialPayload,
  PasskeyRegistrationInput,
  PasskeyStore,
} from "./passkey-store.js";

export interface WebAuthnCdpDebugger {
  isAttached(): boolean;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface WebAuthnTabHandle {
  tabId: string;
  getUrl(): string;
  getDebugger(): WebAuthnCdpDebugger;
  ensureDebuggerAttached?(): boolean;
}

interface TabWebAuthnState {
  handle: WebAuthnTabHandle;
  authenticatorId: string | null;
  enabled: boolean;
  syncedOriginKey: string | null;
  loadedCredentialIds: Set<string>;
  /** True while programmatically calling clearCredentials/addCredential */
  isSyncing: boolean;
  /** Serialized async work chain per tab */
  queue: Promise<void>;
}

const PRIMARY_VIRTUAL_AUTHENTICATOR_OPTIONS = {
  protocol: "ctap2",
  ctap2Version: "ctap2_1",
  transport: "internal",
  hasResidentKey: true,
  hasUserVerification: true,
  hasLargeBlob: true,
  hasCredBlob: true,
  hasMinPinLength: false,
  hasPrf: true,
  automaticPresenceSimulation: true,
  isUserVerified: true,
  defaultBackupEligibility: true,
  defaultBackupState: true,
} as const;

const FALLBACK_VIRTUAL_AUTHENTICATOR_OPTIONS = {
  protocol: "ctap2",
  transport: "internal",
  hasResidentKey: true,
  hasUserVerification: true,
  automaticPresenceSimulation: true,
  isUserVerified: true,
} as const;

function parseCdpCredentialEventPayload(
  raw: unknown,
): PasskeyRegistrationInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const credentialId = typeof rec.credentialId === "string" ? rec.credentialId.trim() : "";
  const rpId = typeof rec.rpId === "string" ? rec.rpId.trim() : "";
  const privateKey = typeof rec.privateKey === "string" ? rec.privateKey.trim() : "";
  if (!credentialId || !rpId || !privateKey) return null;

  return {
    credentialId,
    rpId,
    privateKey,
    isResidentCredential: Boolean(rec.isResidentCredential),
    signCount: typeof rec.signCount === "number" ? rec.signCount : 0,
    ...(typeof rec.userHandle === "string" && rec.userHandle.trim()
      ? { userHandle: rec.userHandle.trim() }
      : {}),
    ...(typeof rec.userName === "string" ? { userName: rec.userName } : {}),
    ...(typeof rec.userDisplayName === "string" ? { userDisplayName: rec.userDisplayName } : {}),
    ...(typeof rec.backupEligibility === "boolean"
      ? { backupEligibility: rec.backupEligibility }
      : {}),
    ...(typeof rec.backupState === "boolean" ? { backupState: rec.backupState } : {}),
    ...(typeof rec.largeBlob === "string" && rec.largeBlob.trim()
      ? { largeBlob: rec.largeBlob.trim() }
      : {}),
  };
}

/**
 * Coordinates per-tab Chromium DevTools Protocol (CDP) `WebAuthn` virtual authenticators
 * backed by Conductor's encrypted `PasskeyStore`.
 *
 * Security & correctness invariants:
 * - Only enables the virtual authenticator when `passkeyStore.isEffectiveAutoRespondEnabled()`
 *   is true (i.e. user toggle ON AND OS Keychain / safeStorage encryption available).
 * - Strictly isolates credentials per origin: on every cross-origin navigation, immediately
 *   clears the tab's virtual authenticator and loads ONLY passkeys matching the target URL's
 *   RP ID under W3C WebAuthn secure-origin + suffix rules.
 * - Serializes CDP operations per tab so navigation redirects, registrations, deletions, and
 *   setting toggles never race.
 * - Never logs or returns decrypted private keys.
 */
export class BrowserWebAuthnManager {
  private passkeyStore: PasskeyStore | null = null;
  private onPasskeysChanged: (() => void) | null = null;
  private tabs = new Map<string, TabWebAuthnState>();

  constructor(options?: {
    passkeyStore?: PasskeyStore | null;
    onPasskeysChanged?: (() => void) | null;
  }) {
    this.passkeyStore = options?.passkeyStore ?? null;
    this.onPasskeysChanged = options?.onPasskeysChanged ?? null;
  }

  public setPasskeyStore(
    passkeyStore: PasskeyStore | null,
    onPasskeysChanged?: (() => void) | null,
  ): void {
    this.passkeyStore = passkeyStore;
    if (onPasskeysChanged !== undefined) {
      this.onPasskeysChanged = onPasskeysChanged;
    }
    void this.syncAllTabs({ force: true });
  }

  public onDebuggerAttached(handle: WebAuthnTabHandle): Promise<void> {
    const existing = this.tabs.get(handle.tabId);
    if (existing) {
      existing.handle = handle;
      existing.authenticatorId = null;
      existing.enabled = false;
      existing.syncedOriginKey = null;
      existing.loadedCredentialIds.clear();
    } else {
      this.tabs.set(handle.tabId, {
        handle,
        authenticatorId: null,
        enabled: false,
        syncedOriginKey: null,
        loadedCredentialIds: new Set(),
        isSyncing: false,
        queue: Promise.resolve(),
      });
    }
    return this.syncTab(handle.tabId, { force: true });
  }

  public onDebuggerDetached(tabId: string): void {
    const state = this.tabs.get(tabId);
    if (!state) return;
    state.authenticatorId = null;
    state.enabled = false;
    state.syncedOriginKey = null;
    state.loadedCredentialIds.clear();
  }

  public onTabClosed(tabId: string): void {
    this.tabs.delete(tabId);
  }

  public onTabWillNavigate(tabId: string, targetUrl: string): Promise<void> {
    if (!this.tabs.has(tabId)) return Promise.resolve();
    return this.syncTab(tabId, { urlOverride: targetUrl, force: false });
  }

  public onTabNavigated(tabId: string, committedUrl: string): Promise<void> {
    if (!this.tabs.has(tabId)) return Promise.resolve();
    return this.syncTab(tabId, { urlOverride: committedUrl, force: false });
  }

  public waitForTabSync(tabId: string): Promise<void> {
    const state = this.tabs.get(tabId);
    return state ? state.queue : Promise.resolve();
  }

  public syncAllTabs(options?: { force?: boolean }): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const tabId of this.tabs.keys()) {
      tasks.push(this.syncTab(tabId, { force: options?.force ?? true }));
    }
    return Promise.all(tasks).then(() => undefined);
  }

  public onPasskeyDeleted(rpId: string, credentialId?: string): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const [tabId, state] of this.tabs.entries()) {
      const url = state.handle.getUrl();
      const matchesTab =
        (credentialId && state.loadedCredentialIds.has(credentialId)) ||
        doesUrlMatchRpId(url, rpId).allowed;
      if (!matchesTab) continue;

      tasks.push(
        this.enqueueTabWork(tabId, async (s) => {
          const dbg = s.handle.getDebugger();
          if (!dbg.isAttached() || !s.enabled || !s.authenticatorId) return;
          if (credentialId && s.loadedCredentialIds.has(credentialId)) {
            try {
              await dbg.sendCommand("WebAuthn.removeCredential", {
                authenticatorId: s.authenticatorId,
                credentialId,
              });
              s.loadedCredentialIds.delete(credentialId);
              return;
            } catch {
              // Fall back to full re-sync below
            }
          }
          await this.syncTabInner(s, { force: true });
        }),
      );
    }
    return Promise.all(tasks).then(() => undefined);
  }

  /**
   * Handles CDP `WebAuthn.*` events emitted on a managed tab's debugger.
   * Returns `true` if the event belonged to the `WebAuthn` domain.
   */
  public handleCdpEvent(
    tabId: string,
    method: string,
    params: Record<string, unknown>,
  ): boolean {
    if (!method.startsWith("WebAuthn.")) {
      return false;
    }

    const state = this.tabs.get(tabId);
    const store = this.passkeyStore;
    if (!state || !store) {
      return true;
    }

    const eventAuthId = typeof params.authenticatorId === "string" ? params.authenticatorId : null;
    if (!state.enabled || !state.authenticatorId || eventAuthId !== state.authenticatorId) {
      return true;
    }

    if (method === "WebAuthn.credentialAdded") {
      // Defensive guard: ignore events if Chromium ever fires credentialAdded during our own addCredential sync
      if (state.isSyncing) {
        return true;
      }
      const parsed = parseCdpCredentialEventPayload(params.credential);
      if (!parsed) {
        return true;
      }

      const currentUrl = state.handle.getUrl();
      const saved = store.saveFromWebAuthnEvent(parsed, currentUrl);
      if (!saved.ok) {
        // Purge unauthorized / unpersisted credential from virtual authenticator memory immediately
        const authId = state.authenticatorId;
        const credId = parsed.credentialId;
        void this.enqueueTabWork(tabId, async (s) => {
          const dbg = s.handle.getDebugger();
          if (!dbg.isAttached() || !s.authenticatorId || s.authenticatorId !== authId) return;
          try {
            await dbg.sendCommand("WebAuthn.removeCredential", {
              authenticatorId: authId,
              credentialId: credId,
            });
          } catch {
            // ignore cleanup error
          }
        });
        return true;
      }

      state.loadedCredentialIds.add(parsed.credentialId);
      this.onPasskeysChanged?.();
      void this.syncSiblingTabsForRpId(saved.passkey.rpId, tabId);
      return true;
    }

    if (method === "WebAuthn.credentialAsserted") {
      const cred = (params.credential ?? {}) as Record<string, unknown>;
      const credentialId = typeof cred.credentialId === "string" ? cred.credentialId.trim() : "";
      const rpId = typeof cred.rpId === "string" ? cred.rpId.trim() : "";
      const signCount = typeof cred.signCount === "number" ? cred.signCount : undefined;
      if (!credentialId || !rpId) {
        return true;
      }

      const recorded = store.recordAssertion(
        { rpId, credentialId, signCount },
        state.handle.getUrl(),
      );
      if (recorded.ok) {
        this.onPasskeysChanged?.();
        void this.syncSiblingTabsForRpId(recorded.passkey.rpId, tabId);
      }
      return true;
    }

    return true;
  }

  public getTabRuntimeState(tabId: string): {
    enabled: boolean;
    authenticatorId: string | null;
    syncedOriginKey: string | null;
    loadedCount: number;
  } | null {
    const state = this.tabs.get(tabId);
    if (!state) return null;
    return {
      enabled: state.enabled,
      authenticatorId: state.authenticatorId,
      syncedOriginKey: state.syncedOriginKey,
      loadedCount: state.loadedCredentialIds.size,
    };
  }

  // MARK: - Internals

  private syncTab(
    tabId: string,
    options?: { urlOverride?: string; force?: boolean },
  ): Promise<void> {
    return this.enqueueTabWork(tabId, (state) => this.syncTabInner(state, options));
  }

  private enqueueTabWork(
    tabId: string,
    work: (state: TabWebAuthnState) => Promise<void>,
  ): Promise<void> {
    const state = this.tabs.get(tabId);
    if (!state) return Promise.resolve();

    const next = state.queue
      .catch(() => {})
      .then(async () => {
        const latest = this.tabs.get(tabId);
        if (!latest) return;
        await work(latest);
      })
      .catch(() => {
        // Never leak unhandled rejections from background CDP sync
      });

    state.queue = next;
    return next;
  }

  private async syncTabInner(
    state: TabWebAuthnState,
    options?: { urlOverride?: string; force?: boolean },
  ): Promise<void> {
    const store = this.passkeyStore;
    const effectiveEnabled = Boolean(store?.isEffectiveAutoRespondEnabled());
    let dbg = state.handle.getDebugger();

    if (!effectiveEnabled) {
      await this.teardownTabInner(state);
      return;
    }

    if (!dbg.isAttached()) {
      const reattached = state.handle.ensureDebuggerAttached?.() ?? false;
      dbg = state.handle.getDebugger();
      if (!reattached && !dbg.isAttached()) {
        return;
      }
    }

    const targetUrl = options?.urlOverride ?? state.handle.getUrl();
    const originCheck = evaluateWebAuthnSecureOrigin(targetUrl);
    const targetOriginKey = originCheck.secure ? originCheck.origin : null;

    if (!state.enabled || !state.authenticatorId) {
      const authId = await this.enableVirtualAuthenticator(dbg);
      if (!authId) {
        state.enabled = false;
        state.authenticatorId = null;
        return;
      }
      state.enabled = true;
      state.authenticatorId = authId;
      state.syncedOriginKey = null;
      state.loadedCredentialIds.clear();
    } else if (!options?.force && state.syncedOriginKey === targetOriginKey) {
      // Same origin and no store mutation: avoid redundant clear/re-add
      return;
    }

    const authenticatorId = state.authenticatorId;
    if (!authenticatorId || !store) return;

    const resolved = store.resolveCredentialsForUrl(targetUrl, { recordAudit: true });
    const credentialsToLoad: CdpWebAuthnCredentialPayload[] = resolved.ok
      ? resolved.credentials
      : [];

    state.isSyncing = true;
    try {
      await dbg.sendCommand("WebAuthn.clearCredentials", { authenticatorId });
      state.loadedCredentialIds.clear();

      for (const cred of credentialsToLoad) {
        try {
          await dbg.sendCommand("WebAuthn.addCredential", {
            authenticatorId,
            credential: cred,
          });
          state.loadedCredentialIds.add(cred.credentialId);
        } catch {
          // Skip malformed/incompatible individual credential without aborting remaining ones
        }
      }

      state.syncedOriginKey = targetOriginKey;
    } catch {
      // If the virtual authenticator was invalidated (e.g. debugger detached mid-command), reset state
      if (!dbg.isAttached()) {
        state.enabled = false;
        state.authenticatorId = null;
        state.syncedOriginKey = null;
        state.loadedCredentialIds.clear();
      }
    } finally {
      state.isSyncing = false;
    }
  }

  private async teardownTabInner(state: TabWebAuthnState): Promise<void> {
    const dbg = state.handle.getDebugger();
    const authId = state.authenticatorId;
    const wasEnabled = state.enabled;

    state.authenticatorId = null;
    state.enabled = false;
    state.syncedOriginKey = null;
    state.loadedCredentialIds.clear();

    if (!dbg.isAttached()) return;

    if (authId) {
      try {
        await dbg.sendCommand("WebAuthn.clearCredentials", { authenticatorId: authId });
      } catch {
        // ignore
      }
      try {
        await dbg.sendCommand("WebAuthn.removeVirtualAuthenticator", { authenticatorId: authId });
      } catch {
        // ignore
      }
    }
    if (wasEnabled || authId) {
      try {
        await dbg.sendCommand("WebAuthn.disable");
      } catch {
        // ignore
      }
    }
  }

  private async enableVirtualAuthenticator(dbg: WebAuthnCdpDebugger): Promise<string | null> {
    try {
      await dbg.sendCommand("WebAuthn.enable", { enableUI: false });
    } catch {
      try {
        await dbg.sendCommand("WebAuthn.enable");
      } catch {
        return null;
      }
    }

    try {
      const res = (await dbg.sendCommand("WebAuthn.addVirtualAuthenticator", {
        options: PRIMARY_VIRTUAL_AUTHENTICATOR_OPTIONS,
      })) as { authenticatorId?: string } | null;
      if (typeof res?.authenticatorId === "string" && res.authenticatorId) {
        return res.authenticatorId;
      }
    } catch {
      // Retry with minimal CTAP2 options on older Chromium builds
      try {
        const res = (await dbg.sendCommand("WebAuthn.addVirtualAuthenticator", {
          options: FALLBACK_VIRTUAL_AUTHENTICATOR_OPTIONS,
        })) as { authenticatorId?: string } | null;
        if (typeof res?.authenticatorId === "string" && res.authenticatorId) {
          return res.authenticatorId;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  private syncSiblingTabsForRpId(rpId: string, excludeTabId: string): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const [tabId, state] of this.tabs.entries()) {
      if (tabId === excludeTabId) continue;
      if (doesUrlMatchRpId(state.handle.getUrl(), rpId).allowed) {
        tasks.push(this.syncTab(tabId, { force: true }));
      }
    }
    return Promise.all(tasks).then(() => undefined);
  }
}
