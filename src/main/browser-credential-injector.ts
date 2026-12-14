import {
  MASKED_CREDENTIAL_VALUE,
  parseCredentialSecretRef,
  scrubRawSecretsFromText,
} from "../shared/credentials.js";
import type { CredentialStore } from "./credential-store.js";

export interface BrowserTypeDriver {
  getCurrentUrl(): string;
  focusTarget(target: string): Promise<void>;
  markTargetSecretFilled?(target: string): Promise<void>;
  clearFocusedInput(): Promise<void>;
  insertText(text: string): Promise<void>;
  pressEnter(): Promise<void>;
}

export interface ExecuteBrowserTypeParams {
  target: string;
  text: string;
  clear: boolean;
  submit: boolean;
  driver: BrowserTypeDriver;
  credentialStore?: CredentialStore | null;
}

export interface BrowserTypeResult extends Record<string, unknown> {
  typed: number | string;
  target: string;
  submitted: boolean;
  masked?: boolean;
  credential_ref?: string;
}

/**
 * Executes `browser_type` with zero-leak `secret://<key>` credential resolution:
 * 1. Validates credential key & `allowedDomains` against the live page URL BEFORE focusing or decrypting.
 * 2. Focuses the target element, then re-validates the live page URL (defending against click-triggered redirects)
 *    before decrypting the secret from `safeStorage` immediately prior to CDP `Input.insertText`.
 * 3. Marks the DOM element so subsequent `browser_snapshot` / click calls never read its value back.
 * 4. Scrubs any accidental raw secret occurrence from thrown errors and returns only masked metadata.
 */
export async function executeBrowserTypeWithCredentials(
  params: ExecuteBrowserTypeParams,
): Promise<BrowserTypeResult> {
  const { target, text, clear, submit, driver, credentialStore } = params;
  const secretParse = parseCredentialSecretRef(text);

  if (secretParse === null) {
    await driver.focusTarget(target);
    if (clear) {
      await driver.clearFocusedInput();
    }
    await driver.insertText(text);
    if (submit) {
      await driver.pressEnter();
    }
    return { typed: text.length, target, submitted: submit };
  }

  if (!secretParse.ok) {
    credentialStore?.recordAudit({
      action: "inject_denied",
      ref: text.trim().slice(0, 80),
      targetHost: extractSafeHostForAudit(driver.getCurrentUrl()),
      targetSelector: target,
      allowed: false,
      reason: "invalid_ref",
    });
    throw new Error(secretParse.error);
  }

  if (!credentialStore) {
    throw new Error(
      `Cannot inject ${secretParse.parsed.ref}: credential store is not configured.`,
    );
  }

  // Pre-click check: reject unknown keys or disallowed domains BEFORE clicking or decrypting
  const initialUrl = driver.getCurrentUrl();
  const precheck = credentialStore.precheckInjection(secretParse.parsed.key, initialUrl, {
    targetSelector: target,
    recordAuditOnDeny: true,
  });
  if (!precheck.ok) {
    throw new Error(precheck.error);
  }

  await driver.focusTarget(target);

  // Post-click re-check & just-in-time decryption (prevents click-redirect phishing)
  const postClickUrl = driver.getCurrentUrl();
  const resolved = credentialStore.resolveSecretForUrl(secretParse.parsed.key, postClickUrl, {
    targetSelector: target,
    recordAuditOnDeny: true,
  });
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }

  const decryptedSecret = resolved.secret;
  try {
    if (driver.markTargetSecretFilled) {
      try {
        await driver.markTargetSecretFilled(target);
      } catch {
        // Best-effort DOM attribute marker
      }
    }
    if (clear) {
      await driver.clearFocusedInput();
    }
    await driver.insertText(decryptedSecret);
    if (submit) {
      await driver.pressEnter();
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = scrubRawSecretsFromText(rawMsg, [decryptedSecret]);
    credentialStore.recordAudit({
      action: "inject_denied",
      credentialId: resolved.metadata.id,
      key: resolved.metadata.key,
      ref: resolved.ref,
      targetHost: resolved.currentHost,
      targetSelector: target,
      allowed: false,
      reason: "cdp_input_error",
    });
    throw new Error(safeMsg);
  }

  credentialStore.recordAudit({
    action: "inject_allowed",
    credentialId: resolved.metadata.id,
    key: resolved.metadata.key,
    ref: resolved.ref,
    targetHost: resolved.currentHost,
    targetSelector: target,
    allowed: true,
    reason: resolved.matchedPattern ? `matched:${resolved.matchedPattern}` : "unrestricted",
  });

  return {
    typed: MASKED_CREDENTIAL_VALUE,
    masked: true,
    credential_ref: resolved.ref,
    target,
    submitted: submit,
  };
}

function extractSafeHostForAudit(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    return u.port ? `${u.hostname.toLowerCase()}:${u.port}` : u.hostname.toLowerCase() || u.protocol;
  } catch {
    return null;
  }
}
