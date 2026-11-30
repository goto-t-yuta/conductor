/**
 * Renderer-safe OS detection and path formatting helpers.
 */

export function getDesktopPlatform(): string {
  const g = globalThis as unknown as {
    window?: {
      conductor?: { platform?: string };
      navigator?: { platform?: string; userAgent?: string };
    };
    navigator?: { platform?: string; userAgent?: string };
  };
  const conductorPlatform = g.window?.conductor?.platform;
  if (typeof conductorPlatform === "string" && conductorPlatform.trim()) {
    return conductorPlatform.trim();
  }
  // Only consult navigator in browser-like environments (window present & non-Node.js UA).
  // Node.js 21+ exposes a built-in globalThis.navigator whose platform reflects the CI host OS
  // (e.g. "Linux x86_64" on ubuntu-latest), which must not leak into headless SSR renders/tests.
  const nav = g.window ? (g.window.navigator ?? g.navigator) : undefined;
  if (nav && !/^Node\.js\//i.test(nav.userAgent ?? "")) {
    const hint = `${nav.platform ?? ""} ${nav.userAgent ?? ""}`;
    if (/win/i.test(hint)) return "win32";
    if (/mac/i.test(hint)) return "darwin";
    if (/linux/i.test(hint)) return "linux";
  }
  // Node SSR test environments default to darwin to preserve traffic-light layout expectations
  return "darwin";
}

export function isMacDesktopPlatform(): boolean {
  return getDesktopPlatform() === "darwin";
}

/**
 * Compacts a local filesystem path for compact UI display across macOS, Linux, and Windows:
 * - `/Users/alice/work/conductor` -> `~/work/conductor`
 * - `/home/alice/work/conductor` -> `~/work/conductor`
 * - `C:\Users\alice\work\conductor` -> `~/work/conductor`
 */
export function compactDisplayPath(fullPath: string): string {
  const forward = fullPath.replace(/\\/g, "/");
  const normalized = forward
    .replace(/^\/Users\/[^/]+(?=\/|$)/, "~")
    .replace(/^\/home\/[^/]+(?=\/|$)/, "~")
    .replace(/^[a-zA-Z]:\/Users\/[^/]+(?=\/|$)/i, "~");
  const parts = normalized.split("/").filter(Boolean);
  if (normalized.startsWith("~")) {
    if (parts.length <= 3) return normalized;
    return `~/…/${parts.slice(-2).join("/")}`;
  }
  if (/^[a-zA-Z]:\//.test(normalized)) {
    if (parts.length <= 3) return normalized;
    return `${parts[0]}/…/${parts.slice(-2).join("/")}`;
  }
  if (normalized.startsWith("/")) {
    if (parts.length <= 3) return normalized;
    return `/…/${parts.slice(-2).join("/")}`;
  }
  if (parts.length <= 3) return normalized;
  return `${parts[0]}/…/${parts.slice(-2).join("/")}`;
}
