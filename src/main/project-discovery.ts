import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROJECT_PALETTE, type Project, type ProjectSource } from "../shared/types.js";
import { isFilesystemRoot, normalizePathForCompare } from "./platform.js";
import {
  canonicalDirectory,
  canonicalDirectoryAsync,
  getGitBranch,
  getGitBranchAsync,
} from "./shell-env.js";

export interface DiscoveredProjectSeed {
  path: string;
  name?: string;
  source: ProjectSource;
  lastActiveAt: number; // epoch ms
}

const SKIP_HOME_DIRS_LOWER = new Set([
  "applications",
  "appdata",
  "application data",
  "backups",
  "contacts",
  "desktop",
  "documents",
  "downloads",
  "favorites",
  "library",
  "links",
  "local settings",
  "movies",
  "music",
  "my documents",
  "nethood",
  "onedrive",
  "pictures",
  "printhood",
  "public",
  "recent",
  "saved games",
  "searches",
  "sendto",
  "sites",
  "start menu",
  "templates",
  "videos",
  "3d objects",
  "bin",
  "go",
  "tmp",
  "node_modules",
]);

const PROJECT_MARKERS = [
  ".git",
  "package.json",
  "Cargo.toml",
  "Package.swift",
  "pyproject.toml",
  "go.mod",
];

function isProjectDirectory(dirPath: string, requireGitOnly: boolean): boolean {
  if (requireGitOnly) {
    return fs.existsSync(path.join(dirPath, ".git"));
  }
  return PROJECT_MARKERS.some((marker) => fs.existsSync(path.join(dirPath, marker)));
}

function directoryMtimeMs(dirPath: string): number {
  try {
    const gitHead = path.join(dirPath, ".git", "HEAD");
    if (fs.existsSync(gitHead)) {
      return Math.max(fs.statSync(gitHead).mtimeMs, fs.statSync(dirPath).mtimeMs);
    }
    return fs.statSync(dirPath).mtimeMs;
  } catch {
    return 0;
  }
}

export function scanLocalProjectSeeds(options?: {
  roots?: Array<{ dir: string; requireGitOnly: boolean }>;
  excludePaths?: string[];
}): DiscoveredProjectSeed[] {
  const home = os.homedir();
  const roots = options?.roots ?? [
    { dir: path.join(home, "Documents"), requireGitOnly: false },
    { dir: home, requireGitOnly: true },
  ];
  const excluded = new Set(
    (options?.excludePaths ?? [])
      .map((p) => canonicalDirectory(p))
      .filter((p): p is string => Boolean(p)),
  );
  excluded.add(canonicalDirectory(home) ?? home);

  const found = new Map<string, DiscoveredProjectSeed>();

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      if (root.dir === home && SKIP_HOME_DIRS_LOWER.has(entry.name.toLowerCase())) continue;

      const fullPath = path.join(root.dir, entry.name);
      if (!isProjectDirectory(fullPath, root.requireGitOnly)) continue;

      const canonical = canonicalDirectory(fullPath);
      if (!canonical || excluded.has(canonical) || isFilesystemRoot(canonical)) continue;

      const mtime = directoryMtimeMs(canonical);
      const prev = found.get(canonical);
      if (!prev || mtime > prev.lastActiveAt) {
        found.set(canonical, {
          path: canonical,
          name: path.basename(canonical),
          source: "workspace_scan",
          lastActiveAt: mtime,
        });
      }
    }
  }

  return [...found.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
}

export function mergeDiscoveredProjects(options: {
  existing: Project[];
  seeds: DiscoveredProjectSeed[];
  excludePaths?: string[];
  resolveGitBranchForTopN?: number;
}): Project[] {
  const home = canonicalDirectory(os.homedir()) ?? os.homedir();
  const excluded = new Set(
    (options.excludePaths ?? [])
      .map((p) => canonicalDirectory(p))
      .filter((p): p is string => Boolean(p))
      .map((p) => normalizePathForCompare(p)),
  );
  excluded.add(normalizePathForCompare(home));

  const byPath = new Map<string, Project>();
  for (const p of options.existing) {
    const canonical = canonicalDirectory(p.path);
    if (!canonical || isFilesystemRoot(canonical)) continue;
    const key = normalizePathForCompare(canonical);
    if (excluded.has(key)) continue;
    byPath.set(key, { ...p, path: canonical });
  }

  for (const seed of options.seeds) {
    const canonical = canonicalDirectory(seed.path);
    if (!canonical || isFilesystemRoot(canonical)) continue;
    const key = normalizePathForCompare(canonical);
    if (excluded.has(key)) continue;

    const existing = byPath.get(key);
    const seedIso = new Date(seed.lastActiveAt || Date.now()).toISOString();

    if (existing) {
      const existingTime = existing.lastActiveAt ? Date.parse(existing.lastActiveAt) : 0;
      const mergedSource: ProjectSource =
        existing.source === "manual"
          ? "manual"
          : seed.source === "codex_history"
            ? "codex_history"
            : existing.source ?? seed.source;
      byPath.set(key, {
        ...existing,
        source: mergedSource,
        lastActiveAt: seed.lastActiveAt > existingTime ? seedIso : existing.lastActiveAt ?? seedIso,
      });
    } else {
      const colorIndex = byPath.size % PROJECT_PALETTE.length;
      byPath.set(key, {
        id: crypto.randomUUID(),
        name: seed.name?.trim() || path.basename(canonical) || canonical,
        path: canonical,
        colorHex: PROJECT_PALETTE[colorIndex],
        gitBranch: null,
        addedAt: new Date().toISOString(),
        lastActiveAt: seedIso,
        source: seed.source,
      });
    }
  }

  // Sort: manual & codex_history boosted by recency, then workspace_scan by recency
  const sorted = [...byPath.values()].sort((a, b) => {
    const score = (p: Project) => {
      const t = p.lastActiveAt ? Date.parse(p.lastActiveAt) : Date.parse(p.addedAt);
      const sourceBoost =
        p.source === "manual"
          ? 1_000_000_000_000
          : p.source === "codex_history"
            ? 500_000_000_000
            : 0;
      return sourceBoost + (Number.isFinite(t) ? t : 0);
    };
    return score(b) - score(a);
  });

  const branchLimit = options.resolveGitBranchForTopN ?? 30;
  for (let i = 0; i < Math.min(branchLimit, sorted.length); i += 1) {
    if (!sorted[i].gitBranch) {
      sorted[i] = { ...sorted[i], gitBranch: getGitBranch(sorted[i].path) };
    }
  }

  return sorted;
}

const GIT_BRANCH_CONCURRENCY = 6;

async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isProjectDirectoryAsync(
  dirPath: string,
  requireGitOnly: boolean,
): Promise<boolean> {
  if (requireGitOnly) {
    return pathExistsAsync(path.join(dirPath, ".git"));
  }
  for (const marker of PROJECT_MARKERS) {
    if (await pathExistsAsync(path.join(dirPath, marker))) {
      return true;
    }
  }
  return false;
}

async function directoryMtimeMsAsync(dirPath: string): Promise<number> {
  try {
    const gitHead = path.join(dirPath, ".git", "HEAD");
    const [dirStat, headStat] = await Promise.all([
      fs.promises.stat(dirPath),
      fs.promises.stat(gitHead).catch(() => null),
    ]);
    return headStat ? Math.max(headStat.mtimeMs, dirStat.mtimeMs) : dirStat.mtimeMs;
  } catch {
    return 0;
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= items.length) break;
        await worker(items[idx], idx);
      }
    }),
  );
}

export async function scanLocalProjectSeedsAsync(
  options?: Parameters<typeof scanLocalProjectSeeds>[0] | string[],
): Promise<DiscoveredProjectSeed[]> {
  const home = os.homedir();
  const normalizedOptions = Array.isArray(options)
    ? {
        roots: options.map((dir) => ({ dir, requireGitOnly: dir === home })),
        excludePaths: undefined,
      }
    : options;

  const roots = normalizedOptions?.roots ?? [
    { dir: path.join(home, "Documents"), requireGitOnly: false },
    { dir: home, requireGitOnly: true },
  ];

  const [canonicalHome, ...canonicalExcludes] = await Promise.all([
    canonicalDirectoryAsync(home),
    ...(normalizedOptions?.excludePaths ?? []).map((p) => canonicalDirectoryAsync(p)),
  ]);
  const excluded = new Set(canonicalExcludes.filter((p): p is string => Boolean(p)));
  excluded.add(canonicalHome ?? home);

  const found = new Map<string, DiscoveredProjectSeed>();

  for (const root of roots) {
    if (!(await pathExistsAsync(root.dir))) continue;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const candidateEntries = entries.filter((entry) => {
      if (!entry.isDirectory()) return false;
      if (entry.name.startsWith(".")) return false;
      if (root.dir === home && SKIP_HOME_DIRS_LOWER.has(entry.name.toLowerCase())) return false;
      return true;
    });

    await runWithConcurrency(candidateEntries, 12, async (entry) => {
      const fullPath = path.join(root.dir, entry.name);
      if (!(await isProjectDirectoryAsync(fullPath, root.requireGitOnly))) return;

      const canonical = await canonicalDirectoryAsync(fullPath);
      if (!canonical || excluded.has(canonical) || isFilesystemRoot(canonical)) return;

      const mtime = await directoryMtimeMsAsync(canonical);
      const prev = found.get(canonical);
      if (!prev || mtime > prev.lastActiveAt) {
        found.set(canonical, {
          path: canonical,
          name: path.basename(canonical),
          source: "workspace_scan",
          lastActiveAt: mtime,
        });
      }
    });
  }

  return [...found.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
}

export async function mergeDiscoveredProjectsAsync(
  options: Parameters<typeof mergeDiscoveredProjects>[0],
): Promise<Project[]> {
  const [canonicalHome, ...canonicalExcludes] = await Promise.all([
    canonicalDirectoryAsync(os.homedir()),
    ...(options.excludePaths ?? []).map((p) => canonicalDirectoryAsync(p)),
  ]);
  const home = canonicalHome ?? os.homedir();
  const excluded = new Set(
    canonicalExcludes
      .filter((p): p is string => Boolean(p))
      .map((p) => normalizePathForCompare(p)),
  );
  excluded.add(normalizePathForCompare(home));

  const [existingCanonicals, seedCanonicals] = await Promise.all([
    Promise.all(options.existing.map((p) => canonicalDirectoryAsync(p.path))),
    Promise.all(options.seeds.map((s) => canonicalDirectoryAsync(s.path))),
  ]);

  const byPath = new Map<string, Project>();
  for (let i = 0; i < options.existing.length; i += 1) {
    const p = options.existing[i];
    const canonical = existingCanonicals[i];
    if (!canonical || isFilesystemRoot(canonical)) continue;
    const key = normalizePathForCompare(canonical);
    if (excluded.has(key)) continue;
    byPath.set(key, { ...p, path: canonical });
  }

  for (let i = 0; i < options.seeds.length; i += 1) {
    const seed = options.seeds[i];
    const canonical = seedCanonicals[i];
    if (!canonical || isFilesystemRoot(canonical)) continue;
    const key = normalizePathForCompare(canonical);
    if (excluded.has(key)) continue;

    const existing = byPath.get(key);
    const seedIso = new Date(seed.lastActiveAt || Date.now()).toISOString();

    if (existing) {
      const existingTime = existing.lastActiveAt ? Date.parse(existing.lastActiveAt) : 0;
      const mergedSource: ProjectSource =
        existing.source === "manual"
          ? "manual"
          : seed.source === "codex_history"
            ? "codex_history"
            : existing.source ?? seed.source;
      byPath.set(key, {
        ...existing,
        source: mergedSource,
        lastActiveAt: seed.lastActiveAt > existingTime ? seedIso : existing.lastActiveAt ?? seedIso,
      });
    } else {
      const colorIndex = byPath.size % PROJECT_PALETTE.length;
      byPath.set(key, {
        id: crypto.randomUUID(),
        name: seed.name?.trim() || path.basename(canonical) || canonical,
        path: canonical,
        colorHex: PROJECT_PALETTE[colorIndex],
        gitBranch: null,
        addedAt: new Date().toISOString(),
        lastActiveAt: seedIso,
        source: seed.source,
      });
    }
  }

  // Sort: manual & codex_history boosted by recency, then workspace_scan by recency
  const sorted = [...byPath.values()].sort((a, b) => {
    const score = (p: Project) => {
      const t = p.lastActiveAt ? Date.parse(p.lastActiveAt) : Date.parse(p.addedAt);
      const sourceBoost =
        p.source === "manual"
          ? 1_000_000_000_000
          : p.source === "codex_history"
            ? 500_000_000_000
            : 0;
      return sourceBoost + (Number.isFinite(t) ? t : 0);
    };
    return score(b) - score(a);
  });

  const branchLimit = Math.min(options.resolveGitBranchForTopN ?? 30, sorted.length);
  const indicesToResolve: number[] = [];
  for (let i = 0; i < branchLimit; i += 1) {
    if (!sorted[i].gitBranch) {
      indicesToResolve.push(i);
    }
  }

  await runWithConcurrency(indicesToResolve, GIT_BRANCH_CONCURRENCY, async (idx) => {
    const branch = await getGitBranchAsync(sorted[idx].path);
    sorted[idx] = { ...sorted[idx], gitBranch: branch };
  });

  return sorted;
}
