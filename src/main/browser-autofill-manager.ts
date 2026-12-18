import crypto from "node:crypto";
import {
  buildBrowserAutofillCandidates,
  extractAutofillHost,
  type BrowserAutofillCandidate,
  type BrowserAutofillCandidateKind,
  type BrowserAutofillErrorCode,
  type BrowserAutofillFillMode,
  type BrowserAutofillFocusedFieldKind,
  type BrowserAutofillPageState,
  type BrowserAutofillRequest,
  type BrowserAutofillResult,
} from "../shared/browser-autofill.js";
import {
  normalizeCredentialKey,
  scrubRawSecretsFromText,
  type CredentialErrorCode,
} from "../shared/credentials.js";
import type { UiLocale } from "../shared/i18n.js";
import type { CredentialStore } from "./credential-store.js";

export const AUTOFILL_CONSOLE_PREFIX = "__CONDUCTOR_AUTOFILL__:";
export const AUTOFILL_ISOLATED_WORLD_ID = 9473;

export type AutofillSlotName = "username" | "password" | "focused";

export interface BrowserAutofillTargetSlots {
  hasUsernameField: boolean;
  hasPasswordField: boolean;
  hasFocusedField: boolean;
  focusedFieldKind: BrowserAutofillFocusedFieldKind;
}

export interface BrowserAutofillDriver {
  getCurrentUrl(): string;
  prepareFields(): Promise<BrowserAutofillTargetSlots>;
  focusSlot(slot: AutofillSlotName): Promise<boolean>;
  markSlotSecretFilled?(slot: AutofillSlotName): Promise<void>;
  clearFocusedInput(): Promise<void>;
  insertText(text: string): Promise<void>;
  dispatchSlotChange?(slot: AutofillSlotName): Promise<void>;
  cleanupTargets?(): Promise<void>;
}

export interface ExecuteBrowserAutofillParams {
  request: BrowserAutofillRequest;
  driver: BrowserAutofillDriver;
  credentialStore?: CredentialStore | null;
}

interface ResolvedAutofillOperation {
  slot: AutofillSlotName;
  key: string;
}

function mapStoreErrorCode(code: CredentialErrorCode | undefined): BrowserAutofillErrorCode {
  switch (code) {
    case "domain_not_allowed":
      return "domain_not_allowed";
    case "encryption_unavailable":
      return "encryption_unavailable";
    case "not_found":
    case "missing_secret":
      return "not_found";
    default:
      return "inject_failed";
  }
}

function normalizeOptionalKey(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const normalized = normalizeCredentialKey(raw);
  return normalized || null;
}

function resolveRequestedKeys(request: BrowserAutofillRequest): {
  mode: BrowserAutofillFillMode;
  usernameKey: string | null;
  passwordKey: string | null;
  credentialKey: string | null;
  keysToPrecheck: Array<{ key: string; slotHint: AutofillSlotName }>;
} {
  const usernameKey = normalizeOptionalKey(request.usernameKey);
  const passwordKey = normalizeOptionalKey(request.passwordKey);
  const credentialKey = normalizeOptionalKey(request.credentialKey);
  const explicitMode = request.mode ?? "auto";

  const keysToPrecheck: Array<{ key: string; slotHint: AutofillSlotName }> = [];
  const seen = new Set<string>();
  const addKey = (key: string | null, slotHint: AutofillSlotName) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    keysToPrecheck.push({ key, slotHint });
  };

  if (explicitMode === "username") {
    addKey(usernameKey ?? credentialKey, "username");
    return { mode: "username", usernameKey: usernameKey ?? credentialKey, passwordKey: null, credentialKey: null, keysToPrecheck };
  }
  if (explicitMode === "password") {
    addKey(passwordKey ?? credentialKey, "password");
    return { mode: "password", usernameKey: null, passwordKey: passwordKey ?? credentialKey, credentialKey: null, keysToPrecheck };
  }
  if (explicitMode === "focused") {
    const k = credentialKey ?? passwordKey ?? usernameKey;
    addKey(k, "focused");
    return { mode: "focused", usernameKey: null, passwordKey: null, credentialKey: k, keysToPrecheck };
  }
  if (explicitMode === "pair" || (usernameKey && passwordKey)) {
    addKey(usernameKey, "username");
    addKey(passwordKey, "password");
    return { mode: "pair", usernameKey, passwordKey, credentialKey, keysToPrecheck };
  }
  if (usernameKey) {
    addKey(usernameKey, "username");
    return { mode: "username", usernameKey, passwordKey: null, credentialKey: null, keysToPrecheck };
  }
  if (passwordKey) {
    addKey(passwordKey, "password");
    return { mode: "password", usernameKey: null, passwordKey, credentialKey: null, keysToPrecheck };
  }
  addKey(credentialKey, "focused");
  return { mode: "focused", usernameKey: null, passwordKey: null, credentialKey, keysToPrecheck };
}

/**
 * Executes manual browser credential autofill with strict zero-leak security invariants:
 * 1. Requires explicit `allowed_domains` matching the live page URL BEFORE touching DOM or decrypting.
 * 2. Re-validates the live page URL immediately before decrypting EACH secret (defends against
 *    focus/input-triggered redirects).
 * 3. Supports 1-click paired fill (username + password), 2-step login forms (partial slot fill),
 *    and standalone single-field fills.
 * 4. Marks filled elements with `data-conductor-secret-filled="1"` and scrubs any accidental
 *    secret occurrences from error messages. Never returns or logs raw secrets.
 */
export async function executeBrowserAutofillWithCredentials(
  params: ExecuteBrowserAutofillParams,
): Promise<BrowserAutofillResult> {
  const { request, driver, credentialStore } = params;

  if (!credentialStore) {
    return {
      ok: false,
      filledFields: [],
      filledRefs: [],
      code: "store_unavailable",
      error: "Credential store is not configured.",
    };
  }

  const initialUrl = driver.getCurrentUrl();
  if (!extractAutofillHost(initialUrl)) {
    return {
      ok: false,
      filledFields: [],
      filledRefs: [],
      code: "no_active_page",
      error: "No active http/https page in In-App Browser.",
    };
  }

  if (!credentialStore.isEncryptionAvailable()) {
    return {
      ok: false,
      filledFields: [],
      filledRefs: [],
      code: "encryption_unavailable",
      error: "OS Keychain / Electron safeStorage encryption is unavailable.",
    };
  }

  const resolvedReq = resolveRequestedKeys(request);
  if (resolvedReq.keysToPrecheck.length === 0) {
    return {
      ok: false,
      filledFields: [],
      filledRefs: [],
      code: "not_found",
      error: "No credential key specified for autofill.",
    };
  }

  // Step 1: Pre-focus strict allowed_domains & existence validation (ZERO decryption!)
  for (const item of resolvedReq.keysToPrecheck) {
    const precheck = credentialStore.precheckInjection(item.key, initialUrl, {
      targetSelector: `autofill:${item.slotHint}`,
      recordAuditOnDeny: true,
      requireExplicitAllowedDomains: true,
    });
    if (!precheck.ok) {
      return {
        ok: false,
        filledFields: [],
        filledRefs: [],
        code: mapStoreErrorCode(precheck.code),
        error: precheck.error,
      };
    }
  }

  const filledFields: AutofillSlotName[] = [];
  const filledRefs: string[] = [];
  const secretsForScrub: string[] = [];

  try {
    // Step 2: Inspect live DOM login slots
    const slots = await driver.prepareFields();
    const operations: ResolvedAutofillOperation[] = [];

    if (resolvedReq.mode === "pair") {
      if (resolvedReq.usernameKey && slots.hasUsernameField) {
        operations.push({ slot: "username", key: resolvedReq.usernameKey });
      }
      if (resolvedReq.passwordKey && slots.hasPasswordField) {
        operations.push({ slot: "password", key: resolvedReq.passwordKey });
      }
      if (operations.length === 0 && slots.hasFocusedField) {
        if (slots.focusedFieldKind === "password" && resolvedReq.passwordKey) {
          operations.push({ slot: "focused", key: resolvedReq.passwordKey });
        } else if (slots.focusedFieldKind === "username" && resolvedReq.usernameKey) {
          operations.push({ slot: "focused", key: resolvedReq.usernameKey });
        }
      }
    } else if (resolvedReq.mode === "username" && resolvedReq.usernameKey) {
      if (slots.hasUsernameField) {
        operations.push({ slot: "username", key: resolvedReq.usernameKey });
      } else if (slots.hasFocusedField) {
        operations.push({ slot: "focused", key: resolvedReq.usernameKey });
      }
    } else if (resolvedReq.mode === "password" && resolvedReq.passwordKey) {
      if (slots.hasPasswordField) {
        operations.push({ slot: "password", key: resolvedReq.passwordKey });
      } else if (slots.hasFocusedField) {
        operations.push({ slot: "focused", key: resolvedReq.passwordKey });
      }
    } else if (resolvedReq.credentialKey) {
      if (slots.hasFocusedField) {
        operations.push({ slot: "focused", key: resolvedReq.credentialKey });
      } else if (slots.hasPasswordField && !slots.hasUsernameField) {
        operations.push({ slot: "password", key: resolvedReq.credentialKey });
      } else if (slots.hasUsernameField && !slots.hasPasswordField) {
        operations.push({ slot: "username", key: resolvedReq.credentialKey });
      } else if (slots.hasPasswordField) {
        operations.push({ slot: "password", key: resolvedReq.credentialKey });
      }
    }

    if (operations.length === 0) {
      return {
        ok: false,
        filledFields: [],
        filledRefs: [],
        code: "no_target_field",
        error: "No matching login input field found on this page.",
      };
    }

    // Step 3: Focus each slot, re-validate live URL strictly, decrypt just-in-time, inject via CDP
    for (const op of operations) {
      const focused = await driver.focusSlot(op.slot);
      if (!focused) {
        continue;
      }

      const postFocusUrl = driver.getCurrentUrl();
      const resolved = credentialStore.resolveSecretForUrl(op.key, postFocusUrl, {
        targetSelector: `autofill:${op.slot}`,
        recordAuditOnDeny: true,
        requireExplicitAllowedDomains: true,
      });
      if (!resolved.ok) {
        return {
          ok: false,
          filledFields,
          filledRefs,
          code: mapStoreErrorCode(resolved.code),
          error: resolved.error,
        };
      }

      const decryptedSecret = resolved.secret;
      secretsForScrub.push(decryptedSecret);

      try {
        if (driver.markSlotSecretFilled) {
          try {
            await driver.markSlotSecretFilled(op.slot);
          } catch {
            // Best-effort DOM marker
          }
        }
        await driver.clearFocusedInput();
        await driver.insertText(decryptedSecret);
        if (driver.dispatchSlotChange) {
          try {
            await driver.dispatchSlotChange(op.slot);
          } catch {
            // Best-effort change event
          }
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = scrubRawSecretsFromText(rawMsg, secretsForScrub);
        credentialStore.recordAudit({
          action: "inject_denied",
          credentialId: resolved.metadata.id,
          key: resolved.metadata.key,
          ref: resolved.ref,
          targetHost: resolved.currentHost,
          targetSelector: `autofill:${op.slot}`,
          allowed: false,
          reason: "cdp_input_error",
        });
        return {
          ok: false,
          filledFields,
          filledRefs,
          code: "inject_failed",
          error: safeMsg,
        };
      }

      credentialStore.recordAudit({
        action: "inject_allowed",
        credentialId: resolved.metadata.id,
        key: resolved.metadata.key,
        ref: resolved.ref,
        targetHost: resolved.currentHost,
        targetSelector: `autofill:${op.slot}`,
        allowed: true,
        reason: resolved.matchedPattern
          ? `autofill:${resolved.matchedPattern}`
          : "autofill",
      });

      filledFields.push(op.slot);
      filledRefs.push(resolved.ref);
    }

    if (filledFields.length === 0) {
      return {
        ok: false,
        filledFields: [],
        filledRefs: [],
        code: "no_target_field",
        error: "Could not focus a login input field on this page.",
      };
    }

    return {
      ok: true,
      filledFields,
      filledRefs,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = scrubRawSecretsFromText(rawMsg, secretsForScrub);
    return {
      ok: false,
      filledFields,
      filledRefs,
      code: "inject_failed",
      error: safeMsg,
    };
  } finally {
    if (driver.cleanupTargets) {
      await driver.cleanupTargets().catch(() => {});
    }
  }
}

export interface InPageAutofillItemPayload {
  token: string;
  kind: BrowserAutofillCandidateKind;
  title: string;
  subtitle: string;
  hasUsername: boolean;
  hasPassword: boolean;
}

export interface InPageAutofillSyncPayload {
  nonce: string | null;
  host: string | null;
  locale: UiLocale;
  items: InPageAutofillItemPayload[];
}

/**
 * Generates the self-contained isolated-world script injected into a `WebContentsView` tab.
 *
 * Security invariants:
 * - Runs inside Isolated World `9473` (page scripts in world `0` cannot read `nonce`, `token`s,
 *   or state).
 * - Renders suggestions exclusively inside a `closed` Shadow DOM using `textContent` only
 *   (no `innerHTML` interpolation of untrusted strings).
 * - NEVER receives decrypted secrets or even `secret://` credential keys — only opaque tokens
 *   and non-secret display metadata.
 * - Requires `event.isTrusted === true` on user clicks before posting a selection message.
 */
export function buildBrowserAutofillIsolatedWorldScript(
  payload: InPageAutofillSyncPayload,
): string {
  const serializedPayload = JSON.stringify(payload);
  const serializedPrefix = JSON.stringify(AUTOFILL_CONSOLE_PREFIX);

  return `
(() => {
  const PAYLOAD = ${serializedPayload};
  const PREFIX = ${serializedPrefix};
  const HOST_ID = '__conductor_autofill_host';
  const ELIGIBLE_TYPES = new Set(['', 'text', 'email', 'password', 'tel']);
  const EXCLUDED_RE = /(?:^|[^a-z0-9])(search|query|filter|keyword|otp|totp|2fa|mfa|pin|captcha|verification|verify|passcode|token|coupon|promo|voucher|comment|message|subject|title|address|zip|postal|city|country|card|cvv|cvc)(?:$|[^a-z0-9])|検索|絞り込|認証コード|確認コード|ワンタイム|クーポン|郵便番号|住所|カード番号/i;
  const USER_RE = /(?:^|[^a-z0-9])(user(?:name|_?name|-?name|id|_?id|-?id)?|e?-?mail|login(?:_?id|-?id)?|sign-?in|account|acct|identifier|handle|member(?:_?id|-?id)?|uid)(?:$|[^a-z0-9])|ユーザー|ユーザ|メール|ログイン|アカウント|社員番号|会員番号|会員id/i;
  const PASS_RE = /(?:^|[^a-z0-9])(pass(?:word|wd)?|pwd)(?:$|[^a-z0-9])|パスワード|暗証番号/i;

  function emit(obj) {
    try {
      console.debug(PREFIX + JSON.stringify(obj));
    } catch {}
  }

  function isVisibleInput(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (el.disabled || el.readOnly) return false;
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    if (!ELIGIBLE_TYPES.has(type)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 12) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) {
      return false;
    }
    return true;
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
    if (parts.length === 0 && typeof el.closest === 'function') {
      const parentLabel = el.closest('label');
      if (parentLabel && parentLabel.textContent) {
        parts.push(parentLabel.textContent.trim().slice(0, 80));
      }
    }
    return parts.join(' ');
  }

  function getVisibleInputs(root) {
    const all = Array.from((root || document).querySelectorAll('input'));
    return all.filter(isVisibleInput);
  }

  function findScopeRoot(el) {
    if (el && el.form) return el.form;
    let cur = el ? el.parentElement : null;
    for (let depth = 0; cur && depth < 6; depth += 1) {
      const pass = cur.querySelector('input[type="password"]');
      if (pass && isVisibleInput(pass)) return cur;
      cur = cur.parentElement;
    }
    return document;
  }

  function isPrecedingPasswordInput(el) {
    const scope = findScopeRoot(el);
    const inputs = getVisibleInputs(scope);
    const idx = inputs.indexOf(el);
    if (idx === -1) return false;
    for (let i = idx + 1; i < inputs.length; i += 1) {
      const next = inputs[i];
      const nextType = String(next.getAttribute('type') || next.type || '').trim().toLowerCase();
      if (nextType === 'password') {
        // Confirm el is the nearest preceding non-excluded text/email/tel input before this password field
        for (let j = i - 1; j > idx; j -= 1) {
          const between = inputs[j];
          const bType = String(between.getAttribute('type') || between.type || '').trim().toLowerCase();
          if (bType === '' || bType === 'text' || bType === 'email' || bType === 'tel') {
            return false;
          }
        }
        return true;
      }
    }
    return false;
  }

  function classifyInput(el) {
    if (!isVisibleInput(el)) return 'none';
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    const ac = String(el.getAttribute('autocomplete') || '').trim().toLowerCase();
    const acTokens = ac ? ac.split(/\\s+/).filter(Boolean) : [];
    if (acTokens.includes('one-time-code')) return 'none';
    if (type === 'password' || acTokens.includes('current-password')) return 'password';
    const role = String(el.getAttribute('role') || '').trim().toLowerCase();
    if (role === 'searchbox') return 'other';
    if (acTokens.includes('username') || acTokens.includes('email') || type === 'email') return 'username';

    const hints = [
      el.getAttribute('name') || '',
      el.id || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      getLabelText(el),
    ].join(' ').trim();

    if (hints && EXCLUDED_RE.test(hints)) return 'other';
    if (hints && PASS_RE.test(hints)) return 'password';
    if (hints && USER_RE.test(hints)) return 'username';
    if ((type === '' || type === 'text' || type === 'tel') && isPrecedingPasswordInput(el)) {
      return 'username';
    }
    return 'other';
  }

  function detectLoginFormPresence() {
    const inputs = getVisibleInputs(document);
    for (const input of inputs) {
      const kind = classifyInput(input);
      if (kind === 'password' || kind === 'username') return true;
    }
    return false;
  }

  let state = window.__conductorAutofillState;
  if (!state) {
    state = {
      installed: false,
      nonce: null,
      host: null,
      locale: 'ja',
      items: [],
      hostEl: null,
      shadow: null,
      panelEl: null,
      listEl: null,
      visible: false,
      activeInput: null,
      lastFocusedInput: null,
      selectedIndex: -1,
      suppressUntil: 0,
      lastEmittedKey: '',
      blurTimer: null,
      mutationTimer: null,
    };
    window.__conductorAutofillState = state;
  }

  function removePopoverHost() {
    if (state.blurTimer) {
      clearTimeout(state.blurTimer);
      state.blurTimer = null;
    }
    state.visible = false;
    state.selectedIndex = -1;
    if (state.hostEl && state.hostEl.parentNode) {
      state.hostEl.parentNode.removeChild(state.hostEl);
    }
    state.hostEl = null;
    state.shadow = null;
    state.panelEl = null;
    state.listEl = null;
  }

  function emitPageState(force) {
    if (!state.nonce) return;
    const hasLoginForm = detectLoginFormPresence();
    const active = document.activeElement;
    const focusedFieldKind = active && active.tagName === 'INPUT' ? classifyInput(active) : 'none';
    const dedupeKey = state.nonce + '|' + (hasLoginForm ? '1' : '0') + '|' + focusedFieldKind;
    if (!force && dedupeKey === state.lastEmittedKey) return;
    state.lastEmittedKey = dedupeKey;
    emit({
      nonce: state.nonce,
      type: 'state',
      hasLoginForm,
      focusedFieldKind,
    });
  }

  function hidePopover() {
    state.visible = false;
    state.selectedIndex = -1;
    if (state.panelEl) {
      state.panelEl.style.display = 'none';
    }
  }

  function positionPopover(inputEl) {
    if (!state.panelEl || !inputEl || !inputEl.isConnected) {
      hidePopover();
      return;
    }
    const rect = inputEl.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 12 || rect.bottom < 0 || rect.top > window.innerHeight) {
      hidePopover();
      return;
    }
    const desiredWidth = Math.min(340, Math.max(248, Math.round(rect.width)));
    const margin = 8;
    let left = Math.round(rect.left);
    if (left + desiredWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - desiredWidth - margin);
    }
    if (left < margin) left = margin;

    state.panelEl.style.width = desiredWidth + 'px';
    state.panelEl.style.left = left + 'px';
    state.panelEl.style.display = 'block';

    const panelHeight = state.panelEl.offsetHeight || 160;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let top = Math.round(rect.bottom + 4);
    if (spaceBelow < panelHeight && spaceAbove > spaceBelow) {
      top = Math.max(margin, Math.round(rect.top - panelHeight - 4));
    }
    state.panelEl.style.top = top + 'px';
  }

  function updateSelectedHighlight() {
    if (!state.listEl) return;
    const rows = state.listEl.querySelectorAll('button[data-idx]');
    rows.forEach((btn, idx) => {
      if (idx === state.selectedIndex) {
        btn.setAttribute('data-selected', 'true');
      } else {
        btn.removeAttribute('data-selected');
      }
    });
  }

  function triggerItemSelection(item, modeOverride) {
    if (!item || !state.nonce) return;
    const targetInput = state.activeInput && state.activeInput.isConnected
      ? state.activeInput
      : (state.lastFocusedInput && state.lastFocusedInput.isConnected ? state.lastFocusedInput : null);
    try {
      document.querySelectorAll('[data-conductor-autofill-focused="1"]').forEach((n) => {
        n.removeAttribute('data-conductor-autofill-focused');
      });
      if (targetInput) {
        targetInput.setAttribute('data-conductor-autofill-focused', '1');
      }
    } catch {}
    state.suppressUntil = Date.now() + 900;
    hidePopover();
    const mode = modeOverride || (item.kind === 'pair' ? 'pair' : 'auto');
    emit({
      nonce: state.nonce,
      type: 'select',
      token: item.token,
      mode,
    });
  }

  function ensurePopoverDom() {
    if (state.hostEl && state.hostEl.isConnected && state.shadow && state.panelEl && state.listEl) {
      return;
    }
    const existing = document.getElementById(HOST_ID);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
    const hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;pointer-events:none;';
    const shadow = hostEl.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = \`
      :host { all: initial; }
      .panel {
        position: fixed;
        display: none;
        pointer-events: auto;
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Noto Sans JP", sans-serif;
        border-radius: 12px;
        overflow: hidden;
        background: #ffffff;
        color: #18181b;
        border: 1px solid rgba(99, 102, 241, 0.28);
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
      }
      @media (prefers-color-scheme: dark) {
        .panel {
          background: #161a22;
          color: #f4f4f5;
          border-color: rgba(129, 140, 248, 0.35);
          box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
        }
        .header {
          background: rgba(99, 102, 241, 0.12);
          border-bottom-color: rgba(63, 63, 70, 0.7);
        }
        .domain {
          background: rgba(39, 39, 42, 0.9);
          color: #c7d2fe;
          border-color: rgba(99, 102, 241, 0.3);
        }
        .row:hover, .row[data-selected="true"] {
          background: rgba(99, 102, 241, 0.16);
        }
        .sub { color: #a1a1aa; }
        .footer {
          border-top-color: rgba(63, 63, 70, 0.7);
          color: #71717a;
        }
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 10px;
        background: rgba(79, 70, 229, 0.06);
        border-bottom: 1px solid rgba(228, 228, 231, 0.85);
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        color: #4f46e5;
        white-space: nowrap;
      }
      @media (prefers-color-scheme: dark) {
        .brand { color: #818cf8; }
      }
      .domain {
        font-size: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.9);
        color: #4338ca;
        border: 1px solid rgba(99, 102, 241, 0.25);
        max-width: 150px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .list {
        max-height: 204px;
        overflow-y: auto;
        padding: 4px;
      }
      .row {
        width: 100%;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 8px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease;
      }
      .row:hover, .row[data-selected="true"] {
        background: rgba(79, 70, 229, 0.1);
      }
      .icon {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        background: rgba(79, 70, 229, 0.12);
        color: #4f46e5;
      }
      @media (prefers-color-scheme: dark) {
        .icon {
          background: rgba(129, 140, 248, 0.16);
          color: #a5b4fc;
        }
      }
      .meta {
        min-width: 0;
        flex: 1;
      }
      .top {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .title {
        font-size: 12px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge {
        font-size: 9.5px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 999px;
        flex-shrink: 0;
        letter-spacing: 0.02em;
      }
      .badge-pair {
        background: rgba(16, 185, 129, 0.16);
        color: #047857;
      }
      .badge-pw {
        background: rgba(99, 102, 241, 0.15);
        color: #4338ca;
      }
      .badge-user {
        background: rgba(14, 165, 233, 0.15);
        color: #0369a1;
      }
      @media (prefers-color-scheme: dark) {
        .badge-pair { background: rgba(16, 185, 129, 0.22); color: #6ee7b7; }
        .badge-pw { background: rgba(129, 140, 248, 0.22); color: #c7d2fe; }
        .badge-user { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; }
      }
      .sub {
        font-size: 10.5px;
        color: #71717a;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-top: 1px;
      }
      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 5px 10px;
        font-size: 10px;
        color: #a1a1aa;
        border-top: 1px solid rgba(228, 228, 231, 0.75);
      }
    \`;

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'listbox');

    const header = document.createElement('div');
    header.className = 'header';
    const brand = document.createElement('div');
    brand.className = 'brand';
    const keySvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    keySvg.setAttribute('width', '13');
    keySvg.setAttribute('height', '13');
    keySvg.setAttribute('viewBox', '0 0 24 24');
    keySvg.setAttribute('fill', 'none');
    keySvg.setAttribute('stroke', 'currentColor');
    keySvg.setAttribute('stroke-width', '2.2');
    keySvg.setAttribute('stroke-linecap', 'round');
    keySvg.setAttribute('stroke-linejoin', 'round');
    const c1 = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c1.setAttribute('cx', '7.5');
    c1.setAttribute('cy', '15.5');
    c1.setAttribute('r', '5.5');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p1.setAttribute('d', 'm21 2-9.6 9.6');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p2.setAttribute('d', 'm15.5 7.5 3 3L22 7l-3-3');
    keySvg.appendChild(c1);
    keySvg.appendChild(p1);
    keySvg.appendChild(p2);
    const brandText = document.createElement('span');
    brandText.textContent = 'Conductor Keychain';
    brand.appendChild(keySvg);
    brand.appendChild(brandText);

    const domainEl = document.createElement('span');
    domainEl.className = 'domain';
    domainEl.setAttribute('data-role', 'domain');

    header.appendChild(brand);
    header.appendChild(domainEl);

    const list = document.createElement('div');
    list.className = 'list';

    const footer = document.createElement('div');
    footer.className = 'footer';
    footer.setAttribute('data-role', 'footer');

    panel.appendChild(header);
    panel.appendChild(list);
    panel.appendChild(footer);
    shadow.appendChild(style);
    shadow.appendChild(panel);
    (document.documentElement || document.body).appendChild(hostEl);

    state.hostEl = hostEl;
    state.shadow = shadow;
    state.panelEl = panel;
    state.listEl = list;
  }

  function renderPopoverItems() {
    ensurePopoverDom();
    const domainEl = state.panelEl.querySelector('[data-role="domain"]');
    if (domainEl) domainEl.textContent = state.host || '';
    const footerEl = state.panelEl.querySelector('[data-role="footer"]');
    if (footerEl) {
      footerEl.textContent =
        state.locale === 'en'
          ? 'Click to autofill · ↑↓ Enter · Esc'
          : 'クリックで自動入力 · ↑↓ Enter · Esc';
    }

    const list = state.listEl;
    while (list.firstChild) list.removeChild(list.firstChild);

    state.items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-idx', String(idx));

      const iconWrap = document.createElement('span');
      iconWrap.className = 'icon';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '14');
      svg.setAttribute('height', '14');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      if (item.kind === 'username') {
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2');
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', '12');
        c.setAttribute('cy', '7');
        c.setAttribute('r', '4');
        svg.appendChild(p);
        svg.appendChild(c);
      } else {
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', '7.5');
        c.setAttribute('cy', '15.5');
        c.setAttribute('r', '5.5');
        const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p1.setAttribute('d', 'm21 2-9.6 9.6');
        const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p2.setAttribute('d', 'm15.5 7.5 3 3L22 7l-3-3');
        svg.appendChild(c);
        svg.appendChild(p1);
        svg.appendChild(p2);
      }
      iconWrap.appendChild(svg);

      const meta = document.createElement('span');
      meta.className = 'meta';
      const top = document.createElement('span');
      top.className = 'top';
      const titleEl = document.createElement('span');
      titleEl.className = 'title';
      titleEl.textContent = item.title;
      top.appendChild(titleEl);

      const badge = document.createElement('span');
      if (item.kind === 'pair') {
        badge.className = 'badge badge-pair';
        badge.textContent = 'ID + PW';
      } else if (item.kind === 'password') {
        badge.className = 'badge badge-pw';
        badge.textContent = 'PW';
      } else if (item.kind === 'username') {
        badge.className = 'badge badge-user';
        badge.textContent = 'ID';
      }
      if (badge.textContent) {
        top.appendChild(badge);
      }

      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = item.subtitle;

      meta.appendChild(top);
      meta.appendChild(sub);

      btn.appendChild(iconWrap);
      btn.appendChild(meta);

      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopPropagation();
        triggerItemSelection(item);
      });
      list.appendChild(btn);
    });
  }

  function showPopoverForInput(inputEl) {
    if (!state.nonce || !Array.isArray(state.items) || state.items.length === 0) return;
    if (Date.now() < state.suppressUntil) return;
    if (!inputEl || !isVisibleInput(inputEl)) return;
    state.activeInput = inputEl;
    state.lastFocusedInput = inputEl;
    state.selectedIndex = -1;
    renderPopoverItems();
    state.visible = true;
    positionPopover(inputEl);
  }

  // Teardown when no matching credentials exist for this domain
  if (!PAYLOAD || !PAYLOAD.nonce || !Array.isArray(PAYLOAD.items) || PAYLOAD.items.length === 0) {
    state.nonce = null;
    state.host = null;
    state.items = [];
    removePopoverHost();
    return;
  }

  state.nonce = PAYLOAD.nonce;
  state.host = PAYLOAD.host;
  state.locale = PAYLOAD.locale === 'en' ? 'en' : 'ja';
  state.items = PAYLOAD.items;

  if (!state.installed) {
    state.installed = true;

    document.addEventListener('focusin', (e) => {
      if (!state.nonce || state.items.length === 0) return;
      const target = e.target;
      if (target && target.tagName === 'INPUT') {
        const kind = classifyInput(target);
        if (kind === 'username' || kind === 'password') {
          state.lastFocusedInput = target;
          if (state.blurTimer) {
            clearTimeout(state.blurTimer);
            state.blurTimer = null;
          }
          showPopoverForInput(target);
        } else {
          hidePopover();
        }
      } else if (target !== state.hostEl) {
        hidePopover();
      }
      emitPageState(false);
    }, true);

    document.addEventListener('click', (e) => {
      if (!state.nonce || state.items.length === 0) return;
      const target = e.target;
      if (target === state.hostEl) return;
      if (target && target.tagName === 'INPUT') {
        const kind = classifyInput(target);
        if (kind === 'username' || kind === 'password') {
          state.lastFocusedInput = target;
          if (!state.visible && Date.now() >= state.suppressUntil) {
            showPopoverForInput(target);
          }
        }
      } else if (state.visible) {
        hidePopover();
      }
    }, true);

    document.addEventListener('focusout', () => {
      if (state.blurTimer) clearTimeout(state.blurTimer);
      state.blurTimer = setTimeout(() => {
        state.blurTimer = null;
        const active = document.activeElement;
        if (!active || active !== state.activeInput) {
          hidePopover();
        }
        emitPageState(false);
      }, 140);
    }, true);

    document.addEventListener('input', (e) => {
      if (!state.visible) return;
      if (e.target === state.activeInput) {
        hidePopover();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (!state.visible || !state.items.length) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        state.suppressUntil = Date.now() + 300;
        hidePopover();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        state.selectedIndex = (state.selectedIndex + 1) % state.items.length;
        updateSelectedHighlight();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        state.selectedIndex = state.selectedIndex <= 0 ? state.items.length - 1 : state.selectedIndex - 1;
        updateSelectedHighlight();
        return;
      }
      if (e.key === 'Enter' && state.selectedIndex >= 0 && state.selectedIndex < state.items.length) {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopPropagation();
        triggerItemSelection(state.items[state.selectedIndex]);
      }
    }, true);

    const onViewportChange = () => {
      if (state.visible && state.activeInput) {
        positionPopover(state.activeInput);
      }
    };
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', () => {
      hidePopover();
    });

    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      const mo = new MutationObserver(() => {
        if (!state.nonce) return;
        if (state.mutationTimer) clearTimeout(state.mutationTimer);
        state.mutationTimer = setTimeout(() => {
          state.mutationTimer = null;
          emitPageState(false);
        }, 220);
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  // Refresh open popover or open immediately if user already focused a login field
  const currentActive = document.activeElement;
  if (currentActive && currentActive.tagName === 'INPUT') {
    const kind = classifyInput(currentActive);
    if (kind === 'username' || kind === 'password') {
      state.lastFocusedInput = currentActive;
      if (Date.now() >= state.suppressUntil) {
        showPopoverForInput(currentActive);
      }
    }
  }
  emitPageState(true);
})();
`;
}

/**
 * Generates the isolated-world DOM locator script used immediately prior to Main-process
 * CDP autofill to find and temporarily stamp username, password, and focused input slots.
 */
export function buildPrepareAutofillFieldsScript(): string {
  return `
(() => {
  const ELIGIBLE_TYPES = new Set(['', 'text', 'email', 'password', 'tel']);
  const EXCLUDED_RE = /(?:^|[^a-z0-9])(search|query|filter|keyword|otp|totp|2fa|mfa|pin|captcha|verification|verify|passcode|token|coupon|promo|voucher|comment|message|subject|title|address|zip|postal|city|country|card|cvv|cvc)(?:$|[^a-z0-9])|検索|絞り込|認証コード|確認コード|ワンタイム|クーポン|郵便番号|住所|カード番号/i;
  const USER_RE = /(?:^|[^a-z0-9])(user(?:name|_?name|-?name|id|_?id|-?id)?|e?-?mail|login(?:_?id|-?id)?|sign-?in|account|acct|identifier|handle|member(?:_?id|-?id)?|uid)(?:$|[^a-z0-9])|ユーザー|ユーザ|メール|ログイン|アカウント|社員番号|会員番号|会員id/i;
  const PASS_RE = /(?:^|[^a-z0-9])(pass(?:word|wd)?|pwd)(?:$|[^a-z0-9])|パスワード|暗証番号/i;

  // Hide in-page popover and suppress reopen while Main performs CDP focus/typing
  const state = window.__conductorAutofillState;
  if (state) {
    state.suppressUntil = Date.now() + 1400;
    state.visible = false;
    state.selectedIndex = -1;
    if (state.panelEl) state.panelEl.style.display = 'none';
  }

  document.querySelectorAll('[data-conductor-autofill-slot]').forEach((n) => {
    n.removeAttribute('data-conductor-autofill-slot');
  });

  function isVisibleInput(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (el.disabled || el.readOnly) return false;
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    if (!ELIGIBLE_TYPES.has(type)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 12) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) {
      return false;
    }
    return true;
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
    if (parts.length === 0 && typeof el.closest === 'function') {
      const parentLabel = el.closest('label');
      if (parentLabel && parentLabel.textContent) {
        parts.push(parentLabel.textContent.trim().slice(0, 80));
      }
    }
    return parts.join(' ');
  }

  function getVisibleInputs(root) {
    return Array.from((root || document).querySelectorAll('input')).filter(isVisibleInput);
  }

  function findScopeRoot(el) {
    if (el && el.form) return el.form;
    let cur = el ? el.parentElement : null;
    for (let depth = 0; cur && depth < 6; depth += 1) {
      const pass = cur.querySelector('input[type="password"]');
      if (pass && isVisibleInput(pass)) return cur;
      cur = cur.parentElement;
    }
    return document;
  }

  function classifyInList(el, inputs) {
    if (!isVisibleInput(el)) return 'none';
    const type = String(el.getAttribute('type') || el.type || '').trim().toLowerCase();
    const ac = String(el.getAttribute('autocomplete') || '').trim().toLowerCase();
    const acTokens = ac ? ac.split(/\\s+/).filter(Boolean) : [];
    if (acTokens.includes('one-time-code')) return 'none';
    if (type === 'password' || acTokens.includes('current-password')) return 'password';
    const role = String(el.getAttribute('role') || '').trim().toLowerCase();
    if (role === 'searchbox') return 'other';
    if (acTokens.includes('username') || acTokens.includes('email') || type === 'email') return 'username';

    const hints = [
      el.getAttribute('name') || '',
      el.id || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      getLabelText(el),
    ].join(' ').trim();

    if (hints && EXCLUDED_RE.test(hints)) return 'other';
    if (hints && PASS_RE.test(hints)) return 'password';
    if (hints && USER_RE.test(hints)) return 'username';

    const idx = inputs.indexOf(el);
    if (idx !== -1 && (type === '' || type === 'text' || type === 'tel')) {
      for (let i = idx + 1; i < inputs.length; i += 1) {
        const nextType = String(inputs[i].getAttribute('type') || inputs[i].type || '').trim().toLowerCase();
        if (nextType === 'password') {
          let closer = false;
          for (let j = i - 1; j > idx; j -= 1) {
            const bType = String(inputs[j].getAttribute('type') || inputs[j].type || '').trim().toLowerCase();
            if (bType === '' || bType === 'text' || bType === 'email' || bType === 'tel') {
              closer = true;
              break;
            }
          }
          if (!closer) return 'username';
        }
      }
    }
    return 'other';
  }

  const allInputs = getVisibleInputs(document);
  let focusedEl = null;
  const markedFocused = document.querySelector('[data-conductor-autofill-focused="1"]');
  if (markedFocused && isVisibleInput(markedFocused)) {
    focusedEl = markedFocused;
  } else if (document.activeElement && isVisibleInput(document.activeElement)) {
    focusedEl = document.activeElement;
  } else if (state && state.lastFocusedInput && state.lastFocusedInput.isConnected && isVisibleInput(state.lastFocusedInput)) {
    focusedEl = state.lastFocusedInput;
  }

  const focusedFieldKind = focusedEl ? classifyInList(focusedEl, allInputs) : 'none';
  let usernameEl = null;
  let passwordEl = null;

  if (focusedEl && (focusedFieldKind === 'username' || focusedFieldKind === 'password')) {
    const scope = findScopeRoot(focusedEl);
    const scopeInputs = getVisibleInputs(scope);
    if (focusedFieldKind === 'username') {
      usernameEl = focusedEl;
      const idx = scopeInputs.indexOf(focusedEl);
      for (let i = Math.max(0, idx + 1); i < scopeInputs.length; i += 1) {
        if (classifyInList(scopeInputs[i], scopeInputs) === 'password') {
          passwordEl = scopeInputs[i];
          break;
        }
      }
      if (!passwordEl) {
        passwordEl = scopeInputs.find((el) => classifyInList(el, scopeInputs) === 'password') || null;
      }
    } else {
      passwordEl = focusedEl;
      const idx = scopeInputs.indexOf(focusedEl);
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (classifyInList(scopeInputs[i], scopeInputs) === 'username') {
          usernameEl = scopeInputs[i];
          break;
        }
      }
      if (!usernameEl) {
        for (let i = idx - 1; i >= 0; i -= 1) {
          const t = String(scopeInputs[i].getAttribute('type') || scopeInputs[i].type || '').trim().toLowerCase();
          if (t === '' || t === 'text' || t === 'email' || t === 'tel') {
            usernameEl = scopeInputs[i];
            break;
          }
        }
      }
    }
  }

  // Document-wide login form discovery when not already resolved via focused input
  if (!usernameEl && !passwordEl) {
    const passInput = allInputs.find((el) => classifyInList(el, allInputs) === 'password') || null;
    if (passInput) {
      passwordEl = passInput;
      const scope = findScopeRoot(passInput);
      const scopeInputs = getVisibleInputs(scope);
      const passIdx = scopeInputs.indexOf(passInput);
      for (let i = passIdx - 1; i >= 0; i -= 1) {
        if (classifyInList(scopeInputs[i], scopeInputs) === 'username') {
          usernameEl = scopeInputs[i];
          break;
        }
      }
      if (!usernameEl) {
        for (let i = passIdx - 1; i >= 0; i -= 1) {
          const t = String(scopeInputs[i].getAttribute('type') || scopeInputs[i].type || '').trim().toLowerCase();
          if (t === '' || t === 'text' || t === 'email' || t === 'tel') {
            usernameEl = scopeInputs[i];
            break;
          }
        }
      }
    } else {
      usernameEl = allInputs.find((el) => classifyInList(el, allInputs) === 'username') || null;
    }
  }

  if (usernameEl) usernameEl.setAttribute('data-conductor-autofill-slot', 'username');
  if (passwordEl) {
    const existing = passwordEl.getAttribute('data-conductor-autofill-slot');
    passwordEl.setAttribute('data-conductor-autofill-slot', existing ? existing + ',password' : 'password');
  }
  if (focusedEl) {
    const existing = focusedEl.getAttribute('data-conductor-autofill-slot');
    focusedEl.setAttribute('data-conductor-autofill-slot', existing ? existing + ',focused' : 'focused');
  }

  return {
    hasUsernameField: Boolean(usernameEl),
    hasPasswordField: Boolean(passwordEl),
    hasFocusedField: Boolean(focusedEl),
    focusedFieldKind,
  };
})()
`;
}

export interface AutofillTabHandle {
  tabId: string;
  getUrl(): string;
  executeInIsolatedWorld<T = unknown>(code: string): Promise<T>;
  performAutofill(request: BrowserAutofillRequest): Promise<BrowserAutofillResult>;
}

interface TabAutofillSession {
  handle: AutofillTabHandle;
  syncNonce: string | null;
  origin: string | null;
  host: string | null;
  tokenMap: Map<string, BrowserAutofillCandidate>;
  hasLoginForm: boolean;
  focusedFieldKind: BrowserAutofillFocusedFieldKind;
  candidateCount: number;
}

function extractStrictOrigin(rawUrl: string | null | undefined): string | null {
  const host = extractAutofillHost(rawUrl);
  if (!host || !rawUrl) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Coordinates per-tab in-page login form detection, Closed Shadow DOM suggestion popovers,
 * and nonce-verified autofill triggers strictly scoped to `allowed_domains`.
 */
export class BrowserAutofillManager {
  private credentialStore: CredentialStore | null = null;
  private readonly getLocale: () => UiLocale;
  private readonly onStateChanged?: (state: BrowserAutofillPageState | null) => void;
  private readonly tabs = new Map<string, TabAutofillSession>();
  private activeTabId: string | null = null;

  constructor(options?: {
    credentialStore?: CredentialStore | null;
    getLocale?: () => UiLocale;
    onStateChanged?: (state: BrowserAutofillPageState | null) => void;
  }) {
    this.credentialStore = options?.credentialStore ?? null;
    this.getLocale = options?.getLocale ?? (() => "ja");
    this.onStateChanged = options?.onStateChanged;
  }

  public setCredentialStore(credentialStore: CredentialStore | null): void {
    this.credentialStore = credentialStore;
    void this.syncAllTabs();
  }

  public registerTab(handle: AutofillTabHandle): void {
    this.tabs.set(handle.tabId, {
      handle,
      syncNonce: null,
      origin: null,
      host: null,
      tokenMap: new Map(),
      hasLoginForm: false,
      focusedFieldKind: "none",
      candidateCount: 0,
    });
  }

  public setActiveTab(tabId: string | null): void {
    this.activeTabId = tabId;
    this.emitActiveState();
  }

  public onTabClosed(tabId: string): void {
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = null;
      this.emitActiveState();
    }
  }

  /**
   * Immediately invalidates nonce/tokens on main-frame navigation start so a departing page
   * can never race a cross-origin autofill trigger.
   */
  public onTabWillNavigate(tabId: string): void {
    const session = this.tabs.get(tabId);
    if (!session) return;
    session.syncNonce = null;
    session.origin = null;
    session.host = null;
    session.tokenMap.clear();
    session.hasLoginForm = false;
    session.focusedFieldKind = "none";
    session.candidateCount = 0;
    if (this.activeTabId === tabId) {
      this.emitActiveState();
    }
  }

  public getActivePageState(): BrowserAutofillPageState | null {
    if (!this.activeTabId) return null;
    const session = this.tabs.get(this.activeTabId);
    if (!session) return null;
    const url = session.handle.getUrl();
    return {
      tabId: session.handle.tabId,
      url,
      host: extractAutofillHost(url),
      hasLoginForm: session.hasLoginForm,
      focusedFieldKind: session.focusedFieldKind,
      candidateCount: session.candidateCount,
    };
  }

  public getCandidatesForUrl(
    url: string | null | undefined,
    focusedFieldKind: BrowserAutofillFocusedFieldKind = "none",
  ): BrowserAutofillCandidate[] {
    if (!this.credentialStore || !this.credentialStore.isEncryptionAvailable()) {
      return [];
    }
    const snapshot = this.credentialStore.getVaultSnapshot();
    return buildBrowserAutofillCandidates(snapshot.credentials, url, { focusedFieldKind });
  }

  public async syncAllTabs(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const tabId of this.tabs.keys()) {
      tasks.push(this.syncTab(tabId));
    }
    await Promise.all(tasks);
  }

  public async syncTab(tabId: string): Promise<void> {
    const session = this.tabs.get(tabId);
    if (!session) return;

    const currentUrl = session.handle.getUrl();
    const origin = extractStrictOrigin(currentUrl);
    const host = extractAutofillHost(currentUrl);
    const candidates = origin ? this.getCandidatesForUrl(currentUrl, session.focusedFieldKind) : [];

    if (!origin || !host || candidates.length === 0) {
      const hadActive = session.syncNonce !== null || session.candidateCount > 0 || session.hasLoginForm;
      session.syncNonce = null;
      session.origin = origin;
      session.host = host;
      session.tokenMap.clear();
      session.candidateCount = 0;
      session.hasLoginForm = false;
      session.focusedFieldKind = "none";

      if (hadActive || origin) {
        const teardownScript = buildBrowserAutofillIsolatedWorldScript({
          nonce: null,
          host: null,
          locale: this.getLocale(),
          items: [],
        });
        await session.handle.executeInIsolatedWorld(teardownScript).catch(() => {});
      }
      if (this.activeTabId === tabId) {
        this.emitActiveState();
      }
      return;
    }

    const syncNonce = crypto.randomBytes(16).toString("hex");
    const tokenMap = new Map<string, BrowserAutofillCandidate>();
    const items: InPageAutofillItemPayload[] = candidates.map((cand) => {
      const token = crypto.randomBytes(8).toString("hex");
      tokenMap.set(token, cand);
      return {
        token,
        kind: cand.kind,
        title: cand.title,
        subtitle: cand.subtitle,
        hasUsername: Boolean(cand.usernameKey),
        hasPassword: Boolean(cand.passwordKey),
      };
    });

    session.syncNonce = syncNonce;
    session.origin = origin;
    session.host = host;
    session.tokenMap = tokenMap;
    session.candidateCount = candidates.length;

    const script = buildBrowserAutofillIsolatedWorldScript({
      nonce: syncNonce,
      host,
      locale: this.getLocale(),
      items,
    });
    await session.handle.executeInIsolatedWorld(script).catch(() => {});

    if (this.activeTabId === tabId) {
      this.emitActiveState();
    }
  }

  /**
   * Handles console bridge messages emitted from the isolated-world autofill script.
   * Returns `true` if the message had the autofill prefix (whether accepted or rejected).
   */
  public handleConsoleMessage(tabId: string, rawMessage: string): boolean {
    if (!rawMessage.startsWith(AUTOFILL_CONSOLE_PREFIX)) {
      return false;
    }

    const session = this.tabs.get(tabId);
    if (!session || !session.syncNonce || !session.origin) {
      return true;
    }

    let parsed: {
      nonce?: unknown;
      type?: unknown;
      token?: unknown;
      mode?: unknown;
      hasLoginForm?: unknown;
      focusedFieldKind?: unknown;
    };
    try {
      parsed = JSON.parse(rawMessage.slice(AUTOFILL_CONSOLE_PREFIX.length)) as typeof parsed;
    } catch {
      return true;
    }

    // Strict 128-bit nonce verification blocks forged main-world console messages
    if (typeof parsed.nonce !== "string" || parsed.nonce !== session.syncNonce) {
      return true;
    }

    // Strict live origin check blocks cross-origin race conditions
    const liveOrigin = extractStrictOrigin(session.handle.getUrl());
    if (!liveOrigin || liveOrigin !== session.origin) {
      return true;
    }

    if (parsed.type === "state") {
      const nextHasLoginForm = Boolean(parsed.hasLoginForm);
      const nextFocused: BrowserAutofillFocusedFieldKind =
        parsed.focusedFieldKind === "username" ||
        parsed.focusedFieldKind === "password" ||
        parsed.focusedFieldKind === "other"
          ? parsed.focusedFieldKind
          : "none";
      const changed =
        session.hasLoginForm !== nextHasLoginForm || session.focusedFieldKind !== nextFocused;
      session.hasLoginForm = nextHasLoginForm;
      session.focusedFieldKind = nextFocused;
      if (changed && this.activeTabId === tabId) {
        this.emitActiveState();
      }
      return true;
    }

    if (parsed.type === "select" && typeof parsed.token === "string") {
      const candidate = session.tokenMap.get(parsed.token);
      if (!candidate) {
        return true;
      }
      const requestedMode: BrowserAutofillFillMode =
        parsed.mode === "pair" ||
        parsed.mode === "username" ||
        parsed.mode === "password" ||
        parsed.mode === "focused"
          ? parsed.mode
          : candidate.kind === "pair"
            ? "pair"
            : "auto";
      void session.handle
        .performAutofill({
          usernameKey: candidate.usernameKey,
          passwordKey: candidate.passwordKey,
          credentialKey: candidate.singleKey,
          mode: requestedMode,
        })
        .catch(() => {
          // Errors are safely audited & never throw unhandled rejections
        });
      return true;
    }

    return true;
  }

  private emitActiveState(): void {
    if (!this.onStateChanged) return;
    this.onStateChanged(this.getActivePageState());
  }
}
