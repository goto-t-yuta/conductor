import crypto from "node:crypto";
import {
  buildBrowserAutofillCandidates,
  evaluateStrictAutofillDomainAccess,
  extractAccountHintFromMemo,
  parseCredentialKeyRole,
  stripCredentialRoleFromLabel,
} from "../shared/browser-autofill.js";
import {
  deriveSiteDisplayLabel,
  normalizeOriginForCredentialSave,
  resolveCredentialSaveKeys,
  suggestCredentialSaveKeys,
  type BrowserCredentialNeverSaveResult,
  type BrowserCredentialRevealPasswordResult,
  type BrowserCredentialSaveErrorCode,
  type BrowserCredentialSaveInput,
  type BrowserCredentialSavePrompt,
  type BrowserCredentialSaveResult,
} from "../shared/browser-credential-save.js";
import {
  MASKED_CREDENTIAL_VALUE,
  formatCredentialRef,
  normalizeCredentialLabel,
  normalizeCredentialMemo,
  parseAllowedDomainsInput,
  scrubRawSecretsFromText,
  type CredentialErrorCode,
  type CredentialView,
} from "../shared/credentials.js";
import { AUTOFILL_ISOLATED_WORLD_ID } from "./browser-autofill-manager.js";
import type { CredentialStore } from "./credential-store.js";

export const CREDENTIAL_SAVE_CONSOLE_PREFIX = "__CONDUCTOR_CRED_SAVE__:";
export const CREDENTIAL_SAVE_ISOLATED_WORLD_ID = AUTOFILL_ISOLATED_WORLD_ID;

const DEFAULT_PENDING_ATTEMPT_TTL_MS = 15_000;
const DEFAULT_SETTLE_DELAY_MS = 380;
const DEFAULT_LAST_USERNAME_TTL_MS = 5 * 60 * 1000;
const MANUAL_NAVIGATION_GRACE_MS = 1_500;

export interface CredentialSaveTabHandle {
  tabId: string;
  getUrl(): string;
  executeInIsolatedWorld<T = unknown>(code: string): Promise<T>;
}

export interface CapturedCredentialPayload {
  username: string;
  password: string;
  pageTitle: string;
  url: string;
}

export interface IsolatedPageFormState {
  hasVisiblePasswordInput: boolean;
  hasAuthErrorHint: boolean;
}

interface CapturedDraftRecord {
  username: string;
  password: string;
  origin: string;
  host: string;
  pathname: string;
  pageTitle: string;
  capturedAt: number;
}

interface PendingLoginAttempt {
  attemptId: string;
  username: string;
  password: string;
  origin: string;
  host: string;
  pathname: string;
  pageTitle: string;
  trigger: string;
  submittedAt: number;
  sawAuthError: boolean;
  navigatedAway: boolean;
}

interface ActivePromptRecord {
  prompt: BrowserCredentialSavePrompt;
  /** Stored strictly in Main-process RAM; wiped immediately on save, dismiss, never-save, or close. */
  secretPassword: string;
}

interface TabSaveSession {
  handle: CredentialSaveTabHandle;
  captureNonce: string | null;
  origin: string | null;
  host: string | null;
  pathname: string | null;
  lastUsername: { value: string; host: string; updatedAt: number } | null;
  draft: CapturedDraftRecord | null;
  pendingAttempt: PendingLoginAttempt | null;
  settleTimer: ReturnType<typeof setTimeout> | null;
  expireTimer: ReturnType<typeof setTimeout> | null;
  manualNavigationUntil: number;
}

export interface BrowserCredentialSaveManagerOptions {
  credentialStore?: CredentialStore | null;
  onPromptChanged?: (prompt: BrowserCredentialSavePrompt | null) => void;
  onCredentialsChanged?: () => void;
  now?: () => number;
  settleDelayMs?: number;
  pendingAttemptTtlMs?: number;
}

function mapCredentialErrorCode(
  code: CredentialErrorCode | undefined,
): BrowserCredentialSaveErrorCode {
  switch (code) {
    case "encryption_unavailable":
      return "encryption_unavailable";
    case "invalid_key":
      return "invalid_key";
    case "invalid_domain":
      return "invalid_domain";
    case "duplicate_key":
      return "duplicate_key";
    case "not_found":
      return "not_found";
    default:
      return "storage_error";
  }
}

/**
 * Generates the self-contained isolated-world capture script injected into every
 * `http:` / `https:` `WebContentsView` tab.
 *
 * Security invariants:
 * - Runs strictly in Isolated World `9473` (page scripts in world `0` cannot read captured
 *   credentials, nonce, or helper functions).
 * - NEVER writes plaintext usernames or passwords to `console`, `localStorage`,
 *   `sessionStorage`, or DOM attributes.
 * - Console signals carry ONLY `{ nonce, type, hasUsername, hasPassword, ... }` metadata;
 *   Main pulls the captured values directly via `executeJavaScriptInIsolatedWorld` return value.
 */
export function buildCredentialCaptureIsolatedWorldScript(payload: {
  nonce: string | null;
}): string {
  const serializedNonce = JSON.stringify(payload.nonce);
  const serializedPrefix = JSON.stringify(CREDENTIAL_SAVE_CONSOLE_PREFIX);

  return `
(() => {
  const NONCE = ${serializedNonce};
  const PREFIX = ${serializedPrefix};
  const ELIGIBLE_TYPES = new Set(['', 'text', 'email', 'password', 'tel']);
  const EXCLUDED_INPUT_RE = /(?:^|[^a-z0-9])(search|query|filter|keyword|otp|totp|2fa|mfa|pin|captcha|verification|verify|passcode|token|coupon|promo|voucher|comment|message|subject|title|address|zip|postal|city|country|card|cvv|cvc)(?:$|[^a-z0-9])|検索|絞り込|認証コード|確認コード|ワンタイム|クーポン|郵便番号|住所|カード番号/i;
  const USER_INPUT_RE = /(?:^|[^a-z0-9])(user(?:name|_?name|-?name|id|_?id|-?id)?|e?-?mail|login(?:_?id|-?id)?|sign-?in|account|acct|identifier|handle|member(?:_?id|-?id)?|uid)(?:$|[^a-z0-9])|ユーザー|ユーザ|メール|ログイン|アカウント|社員番号|会員番号|会員id/i;
  const TOGGLE_OR_CANCEL_BTN_RE = /(?:show|hide|toggle|visibility|reveal|eye|cancel|close|back|forgot|reset|clear|表示|非表示|マスク|キャンセル|閉じる|戻る|忘れた|リセット)/i;
  const AUTH_ERROR_RE = /(?:invalid|incorrect|wrong|failed|unauthorized|mismatch|not\s+found|try\s+again|bad\s+credentials|authentication\s+failed|一致しません|誤り|正しくありません|失敗|ログインできません|認証エラー|間違っています)/i;

  let state = window.__conductorCredCaptureState;
  if (!state) {
    state = {
      installed: false,
      nonce: null,
      latestCapture: null,
      lastTypedUsername: '',
      hadVisiblePassword: false,
      draftTimer: null,
      mutationTimer: null,
      lastSubmitAt: 0,
    };
    window.__conductorCredCaptureState = state;
  }

  function emitSignal(obj) {
    if (!state.nonce) return;
    try {
      // Security invariant: NEVER include username or password in console messages.
      console.debug(PREFIX + JSON.stringify(Object.assign({ nonce: state.nonce }, obj)));
    } catch {}
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 10) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) {
      return false;
    }
    return true;
  }

  function isVisibleInput(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (el.disabled) return false;
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    if (!ELIGIBLE_TYPES.has(type)) return false;
    return isVisible(el);
  }

  function isPasswordInput(el) {
    if (!el || el.tagName !== 'INPUT' || el.disabled) return false;
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    if (type === 'password') return true;
    const ac = String(el.getAttribute('autocomplete') || '').trim().toLowerCase();
    return ac.includes('current-password') || ac.includes('new-password');
  }

  function getLabelText(el) {
    const parts = [];
    try {
      if (el.labels && el.labels.length > 0) {
        for (const lbl of el.labels) {
          if (lbl && lbl.textContent) parts.push(lbl.textContent.trim().slice(0, 80));
        }
      }
    } catch {}
    if (parts.length === 0 && el.id) {
      try {
        const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl && lbl.textContent) parts.push(lbl.textContent.trim().slice(0, 80));
      } catch {}
    }
    return parts.join(' ');
  }

  function isUsernameCandidate(el, allowHiddenOrReadonly) {
    if (!el || el.tagName !== 'INPUT' || el.disabled) return false;
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    if (type === 'password') return false;
    if (!allowHiddenOrReadonly) {
      if (el.readOnly || !isVisibleInput(el)) return false;
    } else {
      if (type !== 'hidden' && !ELIGIBLE_TYPES.has(type)) return false;
    }
    const ac = String(el.getAttribute('autocomplete') || '').trim().toLowerCase();
    const acTokens = ac ? ac.split(/\\s+/).filter(Boolean) : [];
    if (acTokens.includes('one-time-code')) return false;
    if (acTokens.includes('username') || acTokens.includes('email') || type === 'email') {
      return true;
    }
    const hints = [
      el.getAttribute('name') || '',
      el.id || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      getLabelText(el),
    ].join(' ').trim();
    if (hints && EXCLUDED_INPUT_RE.test(hints)) return false;
    if (hints && USER_INPUT_RE.test(hints)) return true;
    return false;
  }

  function findScopeForElement(el) {
    if (el && el.tagName === 'FORM') return el;
    if (el && el.form) return el.form;
    let cur = el ? el.parentElement : null;
    for (let depth = 0; cur && depth < 7; depth += 1) {
      const pw = cur.querySelector('input[type="password"]');
      if (pw && isVisibleInput(pw)) return cur;
      cur = cur.parentElement;
    }
    return document;
  }

  function extractCredentialsFromScope(scopeEl) {
    const scope = scopeEl && scopeEl.querySelectorAll ? scopeEl : document;
    const allInputs = Array.from(scope.querySelectorAll('input'));
    const visibleInputs = allInputs.filter(isVisibleInput);
    const visiblePasswords = visibleInputs.filter((el) => isPasswordInput(el));

    // Handle password-change / sign-up forms with new-password fields gracefully
    const newPasswords = visiblePasswords.filter((el) =>
      String(el.getAttribute('autocomplete') || '').toLowerCase().includes('new-password'),
    );
    let chosenPasswordInput = null;
    if (newPasswords.length >= 2) {
      const firstVal = String(newPasswords[0].value || '');
      const secondVal = String(newPasswords[1].value || '');
      if (firstVal && secondVal && firstVal === secondVal) {
        chosenPasswordInput = newPasswords[0];
      } else if (firstVal && !secondVal) {
        chosenPasswordInput = newPasswords[0];
      }
    } else if (newPasswords.length === 1 && String(newPasswords[0].value || '').length > 0) {
      chosenPasswordInput = newPasswords[0];
    }

    if (!chosenPasswordInput) {
      for (let i = visiblePasswords.length - 1; i >= 0; i -= 1) {
        if (String(visiblePasswords[i].value || '').length > 0) {
          chosenPasswordInput = visiblePasswords[i];
          break;
        }
      }
    }

    const password = chosenPasswordInput ? String(chosenPasswordInput.value || '') : '';

    // 1. Explicit username/email input in scope with non-empty value
    let username = '';
    for (const input of visibleInputs) {
      if (input === chosenPasswordInput || isPasswordInput(input)) continue;
      if (isUsernameCandidate(input, false)) {
        const val = String(input.value || '').trim();
        if (val) {
          username = val;
          break;
        }
      }
    }

    // 2. Fallback: nearest preceding visible text/email/tel input before the password field
    if (!username && chosenPasswordInput) {
      const pwIdx = visibleInputs.indexOf(chosenPasswordInput);
      for (let i = pwIdx - 1; i >= 0; i -= 1) {
        const candidate = visibleInputs[i];
        if (isPasswordInput(candidate)) continue;
        const type = String(candidate.getAttribute('type') || candidate.type || '').trim().toLowerCase();
        if (type === '' || type === 'text' || type === 'email' || type === 'tel') {
          const hints = [
            candidate.getAttribute('name') || '',
            candidate.id || '',
            candidate.getAttribute('placeholder') || '',
            candidate.getAttribute('aria-label') || '',
            getLabelText(candidate),
          ].join(' ').trim();
          if (hints && EXCLUDED_INPUT_RE.test(hints)) continue;
          const val = String(candidate.value || '').trim();
          if (val) {
            username = val;
            break;
          }
        }
      }
    }

    // 3. Fallback: readonly or hidden username input in the same form (2-step login flows)
    if (!username) {
      for (const input of allInputs) {
        if (isUsernameCandidate(input, true)) {
          const val = String(input.value || '').trim();
          if (val && val.length <= 160) {
            username = val;
            break;
          }
        }
      }
    }

    // 4. Fallback: username typed earlier in this page (SPA 2-step login)
    if (!username && password && state.lastTypedUsername) {
      username = state.lastTypedUsername;
    }

    if (username) {
      state.lastTypedUsername = username;
    }

    return {
      username,
      password,
      pageTitle: String(document.title || '').slice(0, 120),
      url: String(window.location.href || ''),
    };
  }

  function hasVisiblePasswordInputs() {
    const inputs = Array.from(document.querySelectorAll('input'));
    return inputs.some((el) => isPasswordInput(el) && isVisibleInput(el));
  }

  function detectAuthErrorHint() {
    const selectors = '[role="alert"], [aria-live="assertive"], [aria-invalid="true"], .error, .alert-danger, .alert-error, [data-error]';
    const nodes = Array.from(document.querySelectorAll(selectors)).slice(0, 20);
    for (const node of nodes) {
      if (!isVisible(node)) continue;
      if (node.getAttribute('aria-invalid') === 'true' && isPasswordInput(node)) {
        return true;
      }
      const txt = String(node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 240);
      if (txt && AUTH_ERROR_RE.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function recordCapture(scopeEl, signalType, trigger) {
    if (!state.nonce) return;
    let captured = extractCredentialsFromScope(scopeEl);
    if (!captured.password && scopeEl && scopeEl !== document) {
      const docCaptured = extractCredentialsFromScope(document);
      if (docCaptured.password || (!captured.username && docCaptured.username)) {
        captured = docCaptured;
      }
    }
    if (!captured.password && !captured.username) return;
    if (signalType === 'login_submit' && !captured.password) {
      // Step 1 of 2-step login (username only): sync draft so Main remembers username
      state.latestCapture = captured;
      emitSignal({
        type: 'draft_changed',
        hasUsername: Boolean(captured.username),
        hasPassword: false,
      });
      return;
    }
    state.latestCapture = captured;
    if (signalType === 'login_submit') {
      const now = Date.now();
      if (now - state.lastSubmitAt < 250) return;
      state.lastSubmitAt = now;
      emitSignal({
        type: 'login_submit',
        trigger: trigger || 'form_submit',
        hasUsername: Boolean(captured.username),
        hasPassword: Boolean(captured.password),
      });
    } else {
      emitSignal({
        type: 'draft_changed',
        hasUsername: Boolean(captured.username),
        hasPassword: Boolean(captured.password),
      });
    }
  }

  function isLikelySubmitButton(el) {
    if (!el || el.nodeType !== 1) return false;
    const btn = typeof el.closest === 'function'
      ? el.closest('button, input[type="submit"], input[type="button"], [role="button"]')
      : null;
    if (!btn) return false;
    if (btn.disabled) return false;
    const tag = btn.tagName;
    const type = String(btn.getAttribute('type') || '').trim().toLowerCase();
    const label = [
      btn.textContent || '',
      btn.getAttribute('value') || '',
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      typeof btn.className === 'string' ? btn.className : '',
    ].join(' ').trim();
    if (type !== 'submit' && label && TOGGLE_OR_CANCEL_BTN_RE.test(label)) {
      return false;
    }
    if (tag === 'INPUT' && (type === 'submit' || type === 'button')) return true;
    if (tag === 'BUTTON') {
      if (type === 'reset') return false;
      return true;
    }
    if (btn.getAttribute('role') === 'button') return true;
    return false;
  }

  // Nonce-guarded pull accessors for Main process (NEVER callable from world 0)
  window.__conductorCredCaptureRead = (requestedNonce) => {
    if (!state.nonce || requestedNonce !== state.nonce) return null;
    if (!state.latestCapture) {
      const fresh = extractCredentialsFromScope(document);
      if (!fresh.password && !fresh.username) return null;
      return fresh;
    }
    return state.latestCapture;
  };

  window.__conductorCredCaptureCheckState = (requestedNonce) => {
    if (!state.nonce || requestedNonce !== state.nonce) return null;
    return {
      hasVisiblePasswordInput: hasVisiblePasswordInputs(),
      hasAuthErrorHint: detectAuthErrorHint(),
    };
  };

  if (!NONCE) {
    state.nonce = null;
    state.latestCapture = null;
    return;
  }

  state.nonce = NONCE;
  state.hadVisiblePassword = hasVisiblePasswordInputs();

  if (!state.installed) {
    state.installed = true;

    const scheduleDraftSync = (targetEl) => {
      if (!state.nonce) return;
      if (state.draftTimer) clearTimeout(state.draftTimer);
      state.draftTimer = setTimeout(() => {
        state.draftTimer = null;
        const scope = findScopeForElement(targetEl);
        recordCapture(scope, 'draft_changed', null);
      }, 180);
    };

    document.addEventListener('input', (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'INPUT') return;
      if (isPasswordInput(target) || isUsernameCandidate(target, false)) {
        state.hadVisiblePassword = state.hadVisiblePassword || isPasswordInput(target);
        scheduleDraftSync(target);
      }
    }, true);

    document.addEventListener('change', (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'INPUT') return;
      if (isPasswordInput(target) || isUsernameCandidate(target, false)) {
        const scope = findScopeForElement(target);
        recordCapture(scope, 'draft_changed', null);
      }
    }, true);

    document.addEventListener('submit', (e) => {
      if (!state.nonce) return;
      const form = e.target && e.target.tagName === 'FORM' ? e.target : document;
      recordCapture(form, 'login_submit', 'form_submit');
    }, true);

    document.addEventListener('keydown', (e) => {
      if (!state.nonce || e.key !== 'Enter' || e.isComposing) return;
      const target = e.target;
      if (!target || target.tagName !== 'INPUT') return;
      const scope = findScopeForElement(target);
      if (isPasswordInput(target)) {
        recordCapture(scope, 'login_submit', 'enter_key');
      } else if (isUsernameCandidate(target, false)) {
        const snap = extractCredentialsFromScope(scope);
        if (snap.password) {
          recordCapture(scope, 'login_submit', 'enter_key');
        } else if (snap.username) {
          recordCapture(scope, 'draft_changed', null);
        }
      }
    }, true);

    document.addEventListener('click', (e) => {
      if (!state.nonce) return;
      const target = e.target;
      if (!target || target.nodeType !== 1) return;
      if (!isLikelySubmitButton(target)) return;
      const scope = findScopeForElement(target);
      const snap = extractCredentialsFromScope(scope);
      if (snap.password) {
        recordCapture(scope, 'login_submit', 'submit_click');
      } else if (snap.username) {
        recordCapture(scope, 'draft_changed', null);
      }
    }, true);

    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      const mo = new MutationObserver(() => {
        if (!state.nonce) return;
        if (state.mutationTimer) clearTimeout(state.mutationTimer);
        state.mutationTimer = setTimeout(() => {
          state.mutationTimer = null;
          const nowHasPassword = hasVisiblePasswordInputs();
          if (nowHasPassword !== state.hadVisiblePassword) {
            state.hadVisiblePassword = nowHasPassword;
            emitSignal({
              type: 'form_state',
              hasVisiblePasswordInput: nowHasPassword,
              hasAuthErrorHint: detectAuthErrorHint(),
            });
          }
        }, 140);
      });
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'disabled', 'type'],
      });
    }
  }
})();
`;
}

interface ExistingCredentialMatch {
  kind: "exact" | "update";
  passwordCredId: string;
  passwordKey: string;
  passwordLabel: string;
  passwordDomains: string[];
  usernameCredId: string | null;
  usernameKey: string | null;
}

/**
 * Coordinates login attempt detection, in-memory-only credential staging,
 * duplicate / update detection against `CredentialStore`, and save-confirmation
 * prompt lifecycle for the In-App Chromium Browser.
 *
 * Security invariants:
 * - Plaintext passwords are kept strictly in Main-process RAM and NEVER written to disk,
 *   logs, console output, audit trails, or push IPC payloads.
 * - All temporary memory is wiped immediately upon save, update, dismiss, never-save,
 *   tab close, expiry, or app shutdown.
 */
export class BrowserCredentialSaveManager {
  private credentialStore: CredentialStore | null = null;
  private readonly onPromptChanged?: (prompt: BrowserCredentialSavePrompt | null) => void;
  private onCredentialsChanged?: () => void;
  private readonly now: () => number;
  private readonly settleDelayMs: number;
  private readonly pendingAttemptTtlMs: number;

  private readonly tabs = new Map<string, TabSaveSession>();
  private readonly activePromptsByTab = new Map<string, ActivePromptRecord>();
  private activeTabId: string | null = null;

  constructor(options?: BrowserCredentialSaveManagerOptions) {
    this.credentialStore = options?.credentialStore ?? null;
    this.onPromptChanged = options?.onPromptChanged;
    this.onCredentialsChanged = options?.onCredentialsChanged;
    this.now = options?.now ?? (() => Date.now());
    this.settleDelayMs = Math.max(0, options?.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS);
    this.pendingAttemptTtlMs = Math.max(
      1_000,
      options?.pendingAttemptTtlMs ?? DEFAULT_PENDING_ATTEMPT_TTL_MS,
    );
  }

  public setCredentialStore(
    credentialStore: CredentialStore | null,
    onCredentialsChanged?: () => void,
  ): void {
    this.credentialStore = credentialStore;
    if (onCredentialsChanged !== undefined) {
      this.onCredentialsChanged = onCredentialsChanged;
    }
  }

  public registerTab(handle: CredentialSaveTabHandle): void {
    this.tabs.set(handle.tabId, {
      handle,
      captureNonce: null,
      origin: null,
      host: null,
      pathname: null,
      lastUsername: null,
      draft: null,
      pendingAttempt: null,
      settleTimer: null,
      expireTimer: null,
      manualNavigationUntil: 0,
    });
  }

  public setActiveTab(tabId: string | null): void {
    this.activeTabId = tabId;
    this.emitActivePrompt();
  }

  public onTabClosed(tabId: string): void {
    const session = this.tabs.get(tabId);
    if (session) {
      this.clearSessionTimers(session);
      this.wipeDraft(session);
      this.wipePendingAttempt(session);
      session.lastUsername = null;
      this.tabs.delete(tabId);
    }
    this.wipeActivePrompt(tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = null;
      this.emitActivePrompt();
    }
  }

  public destroyAll(): void {
    for (const [tabId, session] of this.tabs) {
      this.clearSessionTimers(session);
      this.wipeDraft(session);
      this.wipePendingAttempt(session);
      session.lastUsername = null;
      this.wipeActivePrompt(tabId);
    }
    this.tabs.clear();
    this.activePromptsByTab.clear();
    this.activeTabId = null;
  }

  public markManualNavigation(tabId: string): void {
    const session = this.tabs.get(tabId);
    if (!session) return;
    session.manualNavigationUntil = this.now() + MANUAL_NAVIGATION_GRACE_MS;
    this.wipeDraft(session);
    this.wipePendingAttempt(session);
    this.clearSessionTimers(session);
  }

  public onTabWillNavigate(tabId: string, nextUrl?: string): void {
    const session = this.tabs.get(tabId);
    if (!session) return;
    session.captureNonce = null;

    if (this.now() < session.manualNavigationUntil) {
      this.wipeDraft(session);
      this.wipePendingAttempt(session);
      return;
    }

    // If a login submit is already pending, preserve it across the post-login navigation!
    if (session.pendingAttempt && this.isPendingAttemptFresh(session.pendingAttempt)) {
      const nextInfo = normalizeOriginForCredentialSave(nextUrl);
      if (
        !nextInfo ||
        nextInfo.origin !== session.pendingAttempt.origin ||
        nextInfo.pathname !== session.pendingAttempt.pathname
      ) {
        session.pendingAttempt.navigatedAway = true;
      }
      this.wipeDraft(session);
      return;
    }

    // No pending login submit: wipe any unsaved draft from RAM on navigation
    this.wipeDraft(session);
  }

  public async syncTab(tabId: string): Promise<void> {
    const session = this.tabs.get(tabId);
    if (!session) return;

    const currentUrl = session.handle.getUrl();
    const info = normalizeOriginForCredentialSave(currentUrl);
    if (!info) {
      session.captureNonce = null;
      session.origin = null;
      session.host = null;
      session.pathname = null;
      return;
    }

    const nonce = crypto.randomBytes(16).toString("hex");
    session.captureNonce = nonce;
    session.origin = info.origin;
    session.host = info.host;
    session.pathname = info.pathname;

    const script = buildCredentialCaptureIsolatedWorldScript({ nonce });
    await session.handle.executeInIsolatedWorld(script).catch(() => {});

    if (session.pendingAttempt && this.isPendingAttemptFresh(session.pendingAttempt)) {
      this.scheduleAttemptEvaluation(tabId);
    }
  }

  public onTabDidFinishLoad(tabId: string): void {
    const session = this.tabs.get(tabId);
    if (!session) return;
    if (session.pendingAttempt && this.isPendingAttemptFresh(session.pendingAttempt)) {
      this.scheduleAttemptEvaluation(tabId);
    }
  }

  public onTabDidNavigateInPage(tabId: string, url?: string): void {
    const session = this.tabs.get(tabId);
    if (!session) return;
    const info = normalizeOriginForCredentialSave(url ?? session.handle.getUrl());
    if (info) {
      session.origin = info.origin;
      session.host = info.host;
      session.pathname = info.pathname;
    }
    if (session.pendingAttempt && this.isPendingAttemptFresh(session.pendingAttempt)) {
      if (
        info &&
        (info.origin !== session.pendingAttempt.origin ||
          info.pathname !== session.pendingAttempt.pathname)
      ) {
        session.pendingAttempt.navigatedAway = true;
      }
      this.scheduleAttemptEvaluation(tabId);
    }
  }

  /**
   * Notifies the save manager of a 401/403 HTTP response observed via CDP Network events
   * so failed AJAX/SPA logins do not falsely trigger a save prompt.
   */
  public onHttpAuthError(tabId: string, status: number, responseUrl?: string): void {
    if (status !== 401 && status !== 403) return;
    const session = this.tabs.get(tabId);
    if (!session || !session.pendingAttempt) return;
    if (!this.isPendingAttemptFresh(session.pendingAttempt)) return;

    if (responseUrl) {
      const respInfo = normalizeOriginForCredentialSave(responseUrl);
      // Ignore third-party analytics/CDN 401s on unrelated domains if origin clearly differs
      if (respInfo && respInfo.host !== session.pendingAttempt.host) {
        const attemptRoot = session.pendingAttempt.host.split(".").slice(-2).join(".");
        const respRoot = respInfo.host.split(".").slice(-2).join(".");
        if (attemptRoot !== respRoot) return;
      }
    }

    session.pendingAttempt.sawAuthError = true;
    if (session.settleTimer) {
      clearTimeout(session.settleTimer);
      session.settleTimer = null;
    }
  }

  /**
   * Handles secret-free console bridge signals emitted from the isolated-world capture script.
   * Returns `true` when the message had `CREDENTIAL_SAVE_CONSOLE_PREFIX`.
   */
  public handleConsoleMessage(tabId: string, rawMessage: string): boolean {
    if (!rawMessage.startsWith(CREDENTIAL_SAVE_CONSOLE_PREFIX)) {
      return false;
    }

    const session = this.tabs.get(tabId);
    if (!session || !session.captureNonce || !session.origin) {
      return true;
    }

    let parsed: {
      nonce?: unknown;
      type?: unknown;
      trigger?: unknown;
      hasUsername?: unknown;
      hasPassword?: unknown;
      hasVisiblePasswordInput?: unknown;
      hasAuthErrorHint?: unknown;
    };
    try {
      parsed = JSON.parse(rawMessage.slice(CREDENTIAL_SAVE_CONSOLE_PREFIX.length)) as typeof parsed;
    } catch {
      return true;
    }

    // Strict 128-bit nonce check blocks forged main-world console messages
    if (typeof parsed.nonce !== "string" || parsed.nonce !== session.captureNonce) {
      return true;
    }

    const liveInfo = normalizeOriginForCredentialSave(session.handle.getUrl());
    if (!liveInfo || liveInfo.origin !== session.origin) {
      return true;
    }

    if (parsed.type === "draft_changed") {
      void this.pullDraftFromIsolatedWorld(tabId, session.captureNonce);
      return true;
    }

    if (parsed.type === "login_submit") {
      const trigger = typeof parsed.trigger === "string" ? parsed.trigger : "form_submit";
      void this.handleLoginSubmitSignal(tabId, session.captureNonce, trigger);
      return true;
    }

    if (parsed.type === "form_state") {
      const hasVisiblePasswordInput = Boolean(parsed.hasVisiblePasswordInput);
      const hasAuthErrorHint = Boolean(parsed.hasAuthErrorHint);
      if (
        !hasVisiblePasswordInput &&
        !hasAuthErrorHint &&
        session.pendingAttempt &&
        this.isPendingAttemptFresh(session.pendingAttempt) &&
        !session.pendingAttempt.sawAuthError
      ) {
        this.scheduleAttemptEvaluation(tabId);
      }
      return true;
    }

    return true;
  }

  public getActivePrompt(): BrowserCredentialSavePrompt | null {
    if (!this.activeTabId) return null;
    const entry = this.activePromptsByTab.get(this.activeTabId);
    return entry ? { ...entry.prompt } : null;
  }

  /**
   * Returns whether any plaintext secret is currently buffered in memory for `tabId`
   * (used for security & cleanup verification in tests; never exposes the secret).
   */
  public hasEphemeralSecretForTab(tabId: string): boolean {
    const session = this.tabs.get(tabId);
    const active = this.activePromptsByTab.get(tabId);
    return Boolean(
      (session?.draft?.password && session.draft.password.length > 0) ||
        (session?.pendingAttempt?.password && session.pendingAttempt.password.length > 0) ||
        (active?.secretPassword && active.secretPassword.length > 0),
    );
  }

  /**
   * Reveals the pending plaintext password strictly on explicit user click of the
   * password visibility toggle while the exact `promptId` is active.
   */
  public revealPendingPassword(promptId: string): BrowserCredentialRevealPasswordResult {
    const found = this.findActivePromptById(promptId);
    if (!found || !found.record.secretPassword) {
      return { ok: false, error: "Pending credential save prompt not found." };
    }
    return { ok: true, password: found.record.secretPassword };
  }

  /**
   * Dismisses the active prompt ("Close / Don't save this time") and immediately wipes
   * the temporary plaintext password from RAM.
   */
  public dismissPrompt(promptId?: string): { ok: boolean } {
    if (promptId) {
      const found = this.findActivePromptById(promptId);
      if (found) {
        this.wipeActivePrompt(found.tabId);
        const session = this.tabs.get(found.tabId);
        if (session) {
          this.wipePendingAttempt(session);
          this.wipeDraft(session);
          this.clearSessionTimers(session);
        }
        if (this.activeTabId === found.tabId) {
          this.emitActivePrompt();
        }
      }
      return { ok: true };
    }

    if (this.activeTabId) {
      this.wipeActivePrompt(this.activeTabId);
      const session = this.tabs.get(this.activeTabId);
      if (session) {
        this.wipePendingAttempt(session);
        this.wipeDraft(session);
        this.clearSessionTimers(session);
      }
      this.emitActivePrompt();
    }
    return { ok: true };
  }

  /**
   * Marks the prompt's site domain as "Never save passwords" in `CredentialStore`,
   * dismisses the prompt, and wipes all temporary plaintext from RAM.
   */
  public neverSaveSite(promptId: string): BrowserCredentialNeverSaveResult {
    const found = this.findActivePromptById(promptId);
    if (!found) {
      return { ok: false, error: "Pending credential save prompt not found." };
    }
    if (!this.credentialStore) {
      return { ok: false, error: "Credential store is not configured." };
    }

    const res = this.credentialStore.addNeverSaveDomain(found.record.prompt.domain);
    this.wipeActivePrompt(found.tabId);
    const session = this.tabs.get(found.tabId);
    if (session) {
      this.wipePendingAttempt(session);
      this.wipeDraft(session);
      this.clearSessionTimers(session);
    }
    if (this.activeTabId === found.tabId) {
      this.emitActivePrompt();
    }
    if (res.ok) {
      this.onCredentialsChanged?.();
    }
    return res;
  }

  /**
   * Encrypts and persists the pending credential into `CredentialStore` (Keychain / safeStorage),
   * wipes temporary RAM state, and triggers snapshot + autofill sync.
   */
  public savePrompt(input: BrowserCredentialSaveInput): BrowserCredentialSaveResult {
    const found = this.findActivePromptById(input.promptId);
    if (!found) {
      return {
        ok: false,
        code: "not_found",
        error: "Save prompt expired or not found.",
      };
    }

    if (!this.credentialStore) {
      return {
        ok: false,
        code: "storage_error",
        error: "Credential store is not configured.",
      };
    }

    if (!this.credentialStore.isEncryptionAvailable()) {
      return {
        ok: false,
        code: "encryption_unavailable",
        error:
          "OS Keychain / Electron safeStorage encryption is unavailable. Refusing to store credentials in plaintext.",
      };
    }

    const { tabId, record } = found;
    const prompt = record.prompt;
    const password = record.secretPassword;
    if (!password) {
      return {
        ok: false,
        code: "not_found",
        error: "Captured password is no longer available in memory.",
      };
    }

    const parsedDomains = parseAllowedDomainsInput(input.allowedDomains);
    if (parsedDomains.invalid.length > 0 || parsedDomains.domains.length === 0) {
      return {
        ok: false,
        code: "invalid_domain",
        error:
          parsedDomains.invalid.length > 0
            ? `Invalid allowed domain pattern(s): ${parsedDomains.invalid.join(", ")}`
            : "At least one valid allowed domain is required.",
      };
    }

    const username = typeof input.username === "string" ? input.username.trim() : "";
    const hasUsername = username.length > 0;
    const siteLabel = normalizeCredentialLabel(
      (typeof input.label === "string" && input.label.trim()) ||
        prompt.suggestedLabel ||
        parsedDomains.domains[0] ||
        "Site",
    );

    const savedKeys: string[] = [];
    const savedRefs: string[] = [];

    const isUpdateInPlace =
      prompt.mode === "update" &&
      Boolean(prompt.existingPasswordCredentialId) &&
      Boolean(prompt.existingPasswordKey);

    const rawKeyBase = typeof input.keyBase === "string" ? input.keyBase.trim() : "";
    const resolvedKeys = resolveCredentialSaveKeys(
      rawKeyBase || prompt.suggestedKeyBase,
      hasUsername,
    );
    if (!resolvedKeys.ok) {
      return {
        ok: false,
        code: "invalid_key",
        error: resolvedKeys.error,
      };
    }

    const existingKeys = this.credentialStore.getExistingKeySet();

    if (isUpdateInPlace) {
      const existingPassMeta = this.credentialStore.findMetadataByKey(prompt.existingPasswordKey!);
      const existingUserMeta = prompt.existingUsernameKey
        ? this.credentialStore.findMetadataByKey(prompt.existingUsernameKey)
        : null;

      // Preserve existing password key unless user intentionally edited the key base
      const keepExistingPassKey =
        resolvedKeys.keyBase === prompt.suggestedKeyBase ||
        resolvedKeys.passwordKey === prompt.existingPasswordKey;
      const targetPasswordKey = keepExistingPassKey
        ? prompt.existingPasswordKey!
        : resolvedKeys.passwordKey;
      const targetUsernameKey = keepExistingPassKey
        ? (prompt.existingUsernameKey ?? resolvedKeys.usernameKey)
        : resolvedKeys.usernameKey;

      // Check duplicate collisions against unrelated entries
      if (
        targetPasswordKey !== prompt.existingPasswordKey &&
        existingKeys.has(targetPasswordKey)
      ) {
        return {
          ok: false,
          code: "duplicate_key",
          error: `Credential key "${formatCredentialRef(targetPasswordKey)}" already exists.`,
        };
      }
      if (
        hasUsername &&
        targetUsernameKey &&
        targetUsernameKey !== prompt.existingUsernameKey &&
        existingKeys.has(targetUsernameKey)
      ) {
        return {
          ok: false,
          code: "duplicate_key",
          error: `Credential key "${formatCredentialRef(targetUsernameKey)}" already exists.`,
        };
      }

      const mergedDomains = Array.from(
        new Set([...(existingPassMeta?.allowedDomains ?? []), ...parsedDomains.domains]),
      );

      if (hasUsername && targetUsernameKey) {
        const userResult = this.credentialStore.upsert({
          ...(existingUserMeta ? { id: existingUserMeta.id } : {}),
          key: targetUsernameKey,
          label: existingUserMeta?.label || normalizeCredentialLabel(`${siteLabel} (Username)`),
          secret: username,
          allowedDomains: mergedDomains,
          memo: existingUserMeta?.memo ?? "",
        });
        if (!userResult.ok) {
          return {
            ok: false,
            code: mapCredentialErrorCode(userResult.code),
            error: scrubRawSecretsFromText(
              userResult.error ?? "Failed to update username credential.",
              [password],
            ),
          };
        }
        savedKeys.push(targetUsernameKey);
        savedRefs.push(formatCredentialRef(targetUsernameKey));
      }

      const passMemo = hasUsername
        ? normalizeCredentialMemo(`Account: ${username}`)
        : (existingPassMeta?.memo ?? "");

      const passResult = this.credentialStore.upsert({
        id: prompt.existingPasswordCredentialId!,
        key: targetPasswordKey,
        label: existingPassMeta?.label || normalizeCredentialLabel(`${siteLabel} (Password)`),
        secret: password,
        allowedDomains: mergedDomains,
        memo: passMemo,
      });
      if (!passResult.ok) {
        return {
          ok: false,
          code: mapCredentialErrorCode(passResult.code),
          error: scrubRawSecretsFromText(
            passResult.error ?? "Failed to update password credential.",
            [password],
          ),
        };
      }
      savedKeys.push(targetPasswordKey);
      savedRefs.push(formatCredentialRef(targetPasswordKey));
    } else {
      // Create mode: validate both keys for collision before writing either entry
      if (existingKeys.has(resolvedKeys.passwordKey)) {
        return {
          ok: false,
          code: "duplicate_key",
          error: `Credential key "${formatCredentialRef(resolvedKeys.passwordKey)}" already exists.`,
        };
      }
      if (hasUsername && resolvedKeys.usernameKey && existingKeys.has(resolvedKeys.usernameKey)) {
        return {
          ok: false,
          code: "duplicate_key",
          error: `Credential key "${formatCredentialRef(resolvedKeys.usernameKey)}" already exists.`,
        };
      }

      if (hasUsername && resolvedKeys.usernameKey) {
        const userResult = this.credentialStore.upsert({
          key: resolvedKeys.usernameKey,
          label: normalizeCredentialLabel(`${siteLabel} (Username)`),
          secret: username,
          allowedDomains: parsedDomains.domains,
          memo: "",
        });
        if (!userResult.ok) {
          return {
            ok: false,
            code: mapCredentialErrorCode(userResult.code),
            error: scrubRawSecretsFromText(
              userResult.error ?? "Failed to save username credential.",
              [password],
            ),
          };
        }
        savedKeys.push(resolvedKeys.usernameKey);
        savedRefs.push(formatCredentialRef(resolvedKeys.usernameKey));
      }

      const passResult = this.credentialStore.upsert({
        key: resolvedKeys.passwordKey,
        label: normalizeCredentialLabel(`${siteLabel} (Password)`),
        secret: password,
        allowedDomains: parsedDomains.domains,
        memo: hasUsername ? normalizeCredentialMemo(`Account: ${username}`) : "",
      });
      if (!passResult.ok) {
        return {
          ok: false,
          code: mapCredentialErrorCode(passResult.code),
          error: scrubRawSecretsFromText(
            passResult.error ?? "Failed to save password credential.",
            [password],
          ),
        };
      }
      savedKeys.push(resolvedKeys.passwordKey);
      savedRefs.push(formatCredentialRef(resolvedKeys.passwordKey));
    }

    // Success: immediately wipe plaintext from RAM & notify listeners
    const mode = prompt.mode;
    this.wipeActivePrompt(tabId);
    const session = this.tabs.get(tabId);
    if (session) {
      this.wipePendingAttempt(session);
      this.wipeDraft(session);
      this.clearSessionTimers(session);
    }
    if (this.activeTabId === tabId) {
      this.emitActivePrompt();
    }
    this.onCredentialsChanged?.();

    return {
      ok: true,
      mode,
      savedKeys,
      savedRefs,
    };
  }

  // MARK: - Internals

  private async pullDraftFromIsolatedWorld(tabId: string, nonce: string): Promise<void> {
    const session = this.tabs.get(tabId);
    if (!session || session.captureNonce !== nonce) return;

    const captured = await this.readIsolatedCapture(session, nonce);
    if (!captured) return;

    const info = normalizeOriginForCredentialSave(captured.url || session.handle.getUrl());
    if (!info) return;

    const trimmedUser = captured.username.trim();
    if (trimmedUser) {
      session.lastUsername = {
        value: trimmedUser,
        host: info.host,
        updatedAt: this.now(),
      };
    }

    if (captured.password.length > 0) {
      const resolvedUser = trimmedUser || this.resolveRememberedUsername(session, info.host);
      session.draft = {
        username: resolvedUser,
        password: captured.password,
        origin: info.origin,
        host: info.host,
        pathname: info.pathname,
        pageTitle: captured.pageTitle,
        capturedAt: this.now(),
      };
    }
  }

  private async handleLoginSubmitSignal(
    tabId: string,
    nonce: string,
    trigger: string,
  ): Promise<void> {
    const session = this.tabs.get(tabId);
    if (!session) return;

    const attemptId = crypto.randomUUID();
    // Clear any stale previous failed attempt before staging this new submission
    this.wipePendingAttempt(session);
    this.clearSessionTimers(session);

    // Synchronously pre-stage from Main-process RAM draft so an immediate form POST
    // navigation (`did-start-navigation`) never races ahead of `readIsolatedCapture`.
    if (session.draft && session.draft.password.length > 0) {
      this.stagePendingAttempt(session, tabId, {
        attemptId,
        username: session.draft.username,
        password: session.draft.password,
        origin: session.draft.origin,
        host: session.draft.host,
        pathname: session.draft.pathname,
        pageTitle: session.draft.pageTitle,
        trigger,
      });
    }

    const captured = await this.readIsolatedCapture(session, nonce);
    if (!captured || !captured.password) {
      return;
    }

    const info = normalizeOriginForCredentialSave(captured.url || session.handle.getUrl());
    if (!info) return;

    const username =
      captured.username.trim() || this.resolveRememberedUsername(session, info.host);
    if (username) {
      session.lastUsername = {
        value: username,
        host: info.host,
        updatedAt: this.now(),
      };
    }

    const sameAttempt = session.pendingAttempt?.attemptId === attemptId;
    const preservedNavigatedAway = sameAttempt && Boolean(session.pendingAttempt?.navigatedAway);
    const preservedSawAuthError = sameAttempt && Boolean(session.pendingAttempt?.sawAuthError);
    this.stagePendingAttempt(session, tabId, {
      attemptId,
      username,
      password: captured.password,
      origin: info.origin,
      host: info.host,
      pathname: info.pathname,
      pageTitle: captured.pageTitle,
      trigger,
      navigatedAway: preservedNavigatedAway,
      sawAuthError: preservedSawAuthError,
    });

    if (preservedNavigatedAway && !preservedSawAuthError) {
      this.scheduleAttemptEvaluation(tabId);
    }
  }

  private stagePendingAttempt(
    session: TabSaveSession,
    tabId: string,
    params: {
      attemptId: string;
      username: string;
      password: string;
      origin: string;
      host: string;
      pathname: string;
      pageTitle: string;
      trigger: string;
      navigatedAway?: boolean;
      sawAuthError?: boolean;
    },
  ): void {
    this.clearSessionTimers(session);
    session.pendingAttempt = {
      attemptId: params.attemptId,
      username: params.username,
      password: params.password,
      origin: params.origin,
      host: params.host,
      pathname: params.pathname,
      pageTitle: params.pageTitle,
      trigger: params.trigger,
      submittedAt: this.now(),
      sawAuthError: Boolean(params.sawAuthError),
      navigatedAway: Boolean(params.navigatedAway),
    };

    // Expire and wipe pending attempt automatically if login never completes
    session.expireTimer = setTimeout(() => {
      const cur = this.tabs.get(tabId);
      if (!cur) return;
      cur.expireTimer = null;
      this.wipePendingAttempt(cur);
    }, this.pendingAttemptTtlMs);
  }

  private scheduleAttemptEvaluation(tabId: string): void {
    const session = this.tabs.get(tabId);
    if (!session || !session.pendingAttempt) return;
    if (session.settleTimer) {
      clearTimeout(session.settleTimer);
    }
    session.settleTimer = setTimeout(() => {
      session.settleTimer = null;
      void this.evaluatePendingAttempt(tabId);
    }, this.settleDelayMs);
  }

  private async evaluatePendingAttempt(tabId: string): Promise<void> {
    const session = this.tabs.get(tabId);
    if (!session || !session.pendingAttempt) return;

    const attempt = session.pendingAttempt;
    if (!this.isPendingAttemptFresh(attempt)) {
      this.wipePendingAttempt(session);
      this.clearSessionTimers(session);
      return;
    }

    if (attempt.sawAuthError) {
      return;
    }

    const currentInfo = normalizeOriginForCredentialSave(session.handle.getUrl());
    const sameOriginAndPath =
      Boolean(currentInfo) &&
      currentInfo!.origin === attempt.origin &&
      currentInfo!.pathname === attempt.pathname;

    // Inspect live DOM state in the isolated world to guard against failed-login reloads
    let pageState: IsolatedPageFormState | null = null;
    if (session.captureNonce) {
      pageState = await this.checkIsolatedFormState(session, session.captureNonce);
    }

    if (pageState) {
      if (pageState.hasAuthErrorHint && pageState.hasVisiblePasswordInput) {
        return;
      }
      if (sameOriginAndPath && pageState.hasVisiblePasswordInput) {
        // Still showing password form on the same login path -> likely failed login or still submitting
        return;
      }
    } else if (sameOriginAndPath && !attempt.navigatedAway) {
      return;
    }

    // Check store availability & never-save preference
    if (!this.credentialStore || !this.credentialStore.isEncryptionAvailable()) {
      this.wipePendingAttempt(session);
      this.clearSessionTimers(session);
      return;
    }

    if (this.credentialStore.isDomainNeverSave(attempt.origin)) {
      this.wipePendingAttempt(session);
      this.clearSessionTimers(session);
      return;
    }

    const match = this.matchExistingCredentials(attempt);
    if (match?.kind === "exact") {
      // Exact (origin, username, password) already saved -> suppress dialog & wipe RAM
      this.wipePendingAttempt(session);
      this.wipeDraft(session);
      this.clearSessionTimers(session);
      return;
    }

    const promptId = crypto.randomUUID();
    const createdAt = new Date(this.now()).toISOString();

    let prompt: BrowserCredentialSavePrompt;
    if (match?.kind === "update") {
      const parsedPass = parseCredentialKeyRole(match.passwordKey);
      const keyBase = parsedPass.base || match.passwordKey;
      const cleanLabel =
        stripCredentialRoleFromLabel(match.passwordLabel) ||
        deriveSiteDisplayLabel(attempt.pageTitle, attempt.host);

      prompt = {
        promptId,
        tabId,
        mode: "update",
        domain: attempt.host,
        origin: attempt.origin,
        pageTitle: attempt.pageTitle,
        username: attempt.username,
        maskedPassword: MASKED_CREDENTIAL_VALUE,
        hasPassword: true,
        suggestedKeyBase: keyBase,
        suggestedLabel: cleanLabel,
        suggestedUsernameKey:
          match.usernameKey ?? (attempt.username ? `${keyBase}.username` : null),
        suggestedPasswordKey: match.passwordKey,
        existingPasswordCredentialId: match.passwordCredId,
        existingPasswordKey: match.passwordKey,
        existingUsernameCredentialId: match.usernameCredId,
        existingUsernameKey: match.usernameKey,
        createdAt,
      };
    } else {
      const existingKeys = this.credentialStore.getExistingKeySet();
      const suggested = suggestCredentialSaveKeys({
        domain: attempt.host,
        username: attempt.username,
        existingKeys,
      });
      prompt = {
        promptId,
        tabId,
        mode: "create",
        domain: attempt.host,
        origin: attempt.origin,
        pageTitle: attempt.pageTitle,
        username: attempt.username,
        maskedPassword: MASKED_CREDENTIAL_VALUE,
        hasPassword: true,
        suggestedKeyBase: suggested.keyBase,
        suggestedLabel: deriveSiteDisplayLabel(attempt.pageTitle, attempt.host),
        suggestedUsernameKey: suggested.usernameKey,
        suggestedPasswordKey: suggested.passwordKey,
        existingPasswordCredentialId: null,
        existingPasswordKey: null,
        existingUsernameCredentialId: null,
        existingUsernameKey: null,
        createdAt,
      };
    }

    const secretPassword = attempt.password;
    this.wipePendingAttempt(session);
    this.wipeDraft(session);
    this.clearSessionTimers(session);

    this.wipeActivePrompt(tabId);
    this.activePromptsByTab.set(tabId, {
      prompt,
      secretPassword,
    });

    if (this.activeTabId === tabId) {
      this.emitActivePrompt();
    }
  }

  private matchExistingCredentials(
    attempt: PendingLoginAttempt,
  ): ExistingCredentialMatch | null {
    if (!this.credentialStore) return null;
    const snapshot = this.credentialStore.getVaultSnapshot();
    const credByKey = new Map<string, CredentialView>();
    for (const c of snapshot.credentials) {
      credByKey.set(c.key, c);
    }

    const candidates = buildBrowserAutofillCandidates(snapshot.credentials, attempt.origin);
    const attemptUserNorm = attempt.username.trim().toLowerCase();

    let updateMatch: ExistingCredentialMatch | null = null;

    for (const cand of candidates) {
      const passKey = cand.passwordKey ?? cand.singleKey;
      if (!passKey) continue;
      const passView = credByKey.get(passKey);
      if (!passView) continue;

      const passRes = this.credentialStore.resolveSecretForUrl(passKey, attempt.origin, {
        recordAuditOnDeny: false,
        requireExplicitAllowedDomains: true,
      });
      if (!passRes.ok) continue;

      let storedUsername = "";
      let userView: CredentialView | null = null;
      if (cand.usernameKey) {
        userView = credByKey.get(cand.usernameKey) ?? null;
        const userRes = this.credentialStore.resolveSecretForUrl(cand.usernameKey, attempt.origin, {
          recordAuditOnDeny: false,
          requireExplicitAllowedDomains: true,
        });
        if (userRes.ok) {
          storedUsername = userRes.secret.trim();
        }
      }
      if (!storedUsername) {
        storedUsername =
          cand.accountHint?.trim() ||
          extractAccountHintFromMemo(passView.memo)?.trim() ||
          "";
      }

      const storedUserNorm = storedUsername.toLowerCase();
      const samePassword = passRes.secret === attempt.password;

      if (attemptUserNorm) {
        if (storedUserNorm === attemptUserNorm) {
          if (samePassword) {
            return {
              kind: "exact",
              passwordCredId: passView.id,
              passwordKey: passView.key,
              passwordLabel: passView.label,
              passwordDomains: [...passView.allowedDomains],
              usernameCredId: userView?.id ?? null,
              usernameKey: userView?.key ?? null,
            };
          }
          if (!updateMatch) {
            updateMatch = {
              kind: "update",
              passwordCredId: passView.id,
              passwordKey: passView.key,
              passwordLabel: passView.label,
              passwordDomains: [...passView.allowedDomains],
              usernameCredId: userView?.id ?? null,
              usernameKey: userView?.key ?? null,
            };
          }
        }
      } else {
        // Password-only login attempt
        if (samePassword) {
          return {
            kind: "exact",
            passwordCredId: passView.id,
            passwordKey: passView.key,
            passwordLabel: passView.label,
            passwordDomains: [...passView.allowedDomains],
            usernameCredId: userView?.id ?? null,
            usernameKey: userView?.key ?? null,
          };
        }
        if (!storedUserNorm && !updateMatch) {
          updateMatch = {
            kind: "update",
            passwordCredId: passView.id,
            passwordKey: passView.key,
            passwordLabel: passView.label,
            passwordDomains: [...passView.allowedDomains],
            usernameCredId: userView?.id ?? null,
            usernameKey: userView?.key ?? null,
          };
        }
      }
    }

    // Extra safety check: scan any domain-matched password credential not covered above
    if (!updateMatch) {
      for (const cred of snapshot.credentials) {
        if (!cred.hasSecret) continue;
        const access = evaluateStrictAutofillDomainAccess(cred.allowedDomains, attempt.origin);
        if (!access.allowed) continue;
        const role = parseCredentialKeyRole(cred.key).role;
        if (role === "username") continue;
        const res = this.credentialStore.resolveSecretForUrl(cred.key, attempt.origin, {
          recordAuditOnDeny: false,
          requireExplicitAllowedDomains: true,
        });
        if (!res.ok) continue;
        const hint = extractAccountHintFromMemo(cred.memo)?.trim().toLowerCase() ?? "";
        if (res.secret === attempt.password && (!attemptUserNorm || hint === attemptUserNorm)) {
          return {
            kind: "exact",
            passwordCredId: cred.id,
            passwordKey: cred.key,
            passwordLabel: cred.label,
            passwordDomains: [...cred.allowedDomains],
            usernameCredId: null,
            usernameKey: null,
          };
        }
      }
    }

    return updateMatch;
  }

  private async readIsolatedCapture(
    session: TabSaveSession,
    nonce: string,
  ): Promise<CapturedCredentialPayload | null> {
    try {
      const res = await session.handle.executeInIsolatedWorld<CapturedCredentialPayload | null>(
        `window.__conductorCredCaptureRead ? window.__conductorCredCaptureRead(${JSON.stringify(nonce)}) : null`,
      );
      if (!res || typeof res !== "object") return null;
      return {
        username: typeof res.username === "string" ? res.username : "",
        password: typeof res.password === "string" ? res.password : "",
        pageTitle: typeof res.pageTitle === "string" ? res.pageTitle : "",
        url: typeof res.url === "string" ? res.url : "",
      };
    } catch {
      return null;
    }
  }

  private async checkIsolatedFormState(
    session: TabSaveSession,
    nonce: string,
  ): Promise<IsolatedPageFormState | null> {
    try {
      const res = await session.handle.executeInIsolatedWorld<IsolatedPageFormState | null>(
        `window.__conductorCredCaptureCheckState ? window.__conductorCredCaptureCheckState(${JSON.stringify(nonce)}) : null`,
      );
      if (!res || typeof res !== "object") return null;
      return {
        hasVisiblePasswordInput: Boolean(res.hasVisiblePasswordInput),
        hasAuthErrorHint: Boolean(res.hasAuthErrorHint),
      };
    } catch {
      return null;
    }
  }

  private resolveRememberedUsername(session: TabSaveSession, host: string): string {
    if (!session.lastUsername) return "";
    if (this.now() - session.lastUsername.updatedAt > DEFAULT_LAST_USERNAME_TTL_MS) {
      session.lastUsername = null;
      return "";
    }
    if (session.lastUsername.host === host) {
      return session.lastUsername.value;
    }
    return "";
  }

  private isPendingAttemptFresh(attempt: PendingLoginAttempt): boolean {
    return this.now() - attempt.submittedAt <= this.pendingAttemptTtlMs;
  }

  private findActivePromptById(
    promptId: string,
  ): { tabId: string; record: ActivePromptRecord } | null {
    const trimmed = typeof promptId === "string" ? promptId.trim() : "";
    if (!trimmed) return null;
    for (const [tabId, record] of this.activePromptsByTab) {
      if (record.prompt.promptId === trimmed) {
        return { tabId, record };
      }
    }
    return null;
  }

  private clearSessionTimers(session: TabSaveSession): void {
    if (session.settleTimer) {
      clearTimeout(session.settleTimer);
      session.settleTimer = null;
    }
    if (session.expireTimer) {
      clearTimeout(session.expireTimer);
      session.expireTimer = null;
    }
  }

  private wipeDraft(session: TabSaveSession): void {
    if (session.draft) {
      session.draft.password = "";
      session.draft.username = "";
      session.draft = null;
    }
  }

  private wipePendingAttempt(session: TabSaveSession): void {
    if (session.pendingAttempt) {
      session.pendingAttempt.password = "";
      session.pendingAttempt.username = "";
      session.pendingAttempt = null;
    }
  }

  private wipeActivePrompt(tabId: string): void {
    const entry = this.activePromptsByTab.get(tabId);
    if (entry) {
      entry.secretPassword = "";
      this.activePromptsByTab.delete(tabId);
    }
  }

  private emitActivePrompt(): void {
    if (!this.onPromptChanged) return;
    this.onPromptChanged(this.getActivePrompt());
  }
}
