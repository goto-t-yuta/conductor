import fs from "node:fs";
import path from "node:path";
import { app, nativeImage, type NativeImage } from "electron";

export interface ResolveAppIconPathOptions {
  /** Directory containing the compiled main process entry (defaults to `__dirname`). */
  mainDir?: string;
  /** Packaged or development app root returned by `app.getAppPath()`. */
  appPath?: string;
  /** Electron `process.resourcesPath` when packaged. */
  resourcesPath?: string;
  /** Target OS platform (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Custom file existence checker for unit tests. */
  existsSync?: (targetPath: string) => boolean;
}

/**
 * Resolves the absolute path to Conductor's high-resolution application icon.
 * Prefers `build/icon.ico` on Windows (falling back to `build/icon.png`) and
 * `build/icon.png` on macOS/Linux across development and packaged app.asar layouts.
 */
export function resolveAppIconPath(options: ResolveAppIconPathOptions = {}): string | null {
  const mainDir = options.mainDir ?? __dirname;
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;

  const iconFileNames = platform === "win32" ? ["icon.ico", "icon.png"] : ["icon.png"];
  const candidates: string[] = [];

  for (const fileName of iconFileNames) {
    candidates.push(path.resolve(mainDir, "../../build", fileName));
    if (options.appPath) {
      candidates.push(path.join(options.appPath, "build", fileName));
    }
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, "build", fileName));
      candidates.push(path.join(options.resourcesPath, fileName));
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = path.normalize(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (existsSync(normalized)) {
      return normalized;
    }
  }

  return null;
}

/**
 * Loads Conductor's runtime NativeImage icon for `BrowserWindow` and `app.dock.setIcon`.
 * Returns `null` if the icon file is missing or cannot be decoded.
 */
export function loadAppIcon(options: ResolveAppIconPathOptions = {}): NativeImage | null {
  let appPath = options.appPath;
  if (appPath === undefined) {
    try {
      appPath = app.getAppPath();
    } catch {
      appPath = undefined;
    }
  }

  const resourcesPath =
    options.resourcesPath !== undefined
      ? options.resourcesPath
      : typeof process.resourcesPath === "string"
        ? process.resourcesPath
        : undefined;

  const iconPath = resolveAppIconPath({
    ...options,
    appPath,
    resourcesPath,
  });

  if (!iconPath) return null;

  const image = nativeImage.createFromPath(iconPath);
  return image.isEmpty() ? null : image;
}
