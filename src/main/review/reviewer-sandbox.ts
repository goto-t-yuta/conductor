import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  ResolvedReviewExecutionMode,
  ReviewExecutionMode,
} from "../../shared/types.js";
import { REVIEW_OUTPUT_JSON_SCHEMA_STRING } from "./review-schema.js";

/**
 * Env vars scrubbed from reviewer child processes to limit credential exposure
 * under Indirect Prompt Injection while preserving provider CLI auth.
 */
const SCRUBBED_REVIEWER_ENV_KEYS = [
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "NPM_TOKEN",
  "STRIPE_SECRET_KEY",
  "SLACK_BOT_TOKEN",
  "SLACK_TOKEN",
  "DATABASE_URL",
  "POSTGRES_PASSWORD",
  "MYSQL_PWD",
  "REDIS_PASSWORD",
  "PRIVATE_KEY",
] as const;

export function buildReviewerScrubbedEnvOverrides(
  extra?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const overrides: Record<string, string | undefined> = {};
  for (const key of SCRUBBED_REVIEWER_ENV_KEYS) {
    overrides[key] = undefined;
  }
  overrides.GIT_TERMINAL_PROMPT = "0";
  overrides.CI = "1";
  if (extra) {
    Object.assign(overrides, extra);
  }
  return overrides;
}

export function resolveEffectiveExecutionMode(options: {
  configuredMode: ReviewExecutionMode;
  docsOnly: boolean;
  isPostLand: boolean;
}): ResolvedReviewExecutionMode {
  if (options.isPostLand) {
    return "read_only";
  }
  if (options.configuredMode === "read_only") return "read_only";
  if (options.configuredMode === "verify_only") return "verify_only";
  // "auto": docs-only changes use fast read_only; code/test/UI changes use verify_only
  return options.docsOnly ? "read_only" : "verify_only";
}

export async function allocateEphemeralPort(): Promise<number> {
  return new Promise<number>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(0));
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export interface ReviewerSandboxEnvironment {
  mode: ResolvedReviewExecutionMode;
  scratchDir: string;
  targetRepoDir: string;
  /** Cwd passed to the provider process (scratchDir for verify_only without ephemeral worktree, or targetRepoDir) */
  processCwd: string;
  ephemeralWorktreeUsed: boolean;
  dynamicPort: number;
  claudeSettingsPath: string | null;
  claudeHookScriptPath: string | null;
  agySettingsJson: string | null;
  codexThreadSandbox: "read-only" | "workspace-write";
  codexTurnSandboxPolicy: Record<string, unknown>;
  envOverrides: Record<string, string | undefined>;
  cleanup: () => void;
}

/**
 * Generates a fail-closed Node.js PreToolUse hook script for Claude Code `verify-only`
 * runs that denies destructive commands, git state mutations, outbound network tools,
 * and shell write redirects targeting the production worktree.
 */
function buildClaudePreToolUseGuardScript(protectedWorktreePath: string): string {
  const escapedProtected = JSON.stringify(
    path.resolve(protectedWorktreePath).replace(/\\/g, "/"),
  );
  return `#!/usr/bin/env node
const fs = require("node:fs");
const protectedRoot = ${escapedProtected};
let raw = "";
try {
  raw = fs.readFileSync(0, "utf8");
} catch {
  process.exit(0);
}
let payload = null;
try {
  payload = JSON.parse(raw);
} catch {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Invalid hook payload" } }));
  process.exit(0);
}
const toolName = String(payload?.tool_name || "");
if (toolName === "Edit" || toolName === "Write" || toolName === "NotebookEdit") {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Source edits are forbidden in verify-only reviewer mode" } }));
  process.exit(0);
}
if (toolName === "Bash") {
  const cmd = String(payload?.tool_input?.command || "");
  const deniedPatterns = [
    /(?:^|[;&|\\s])rm\\s+-[a-zA-Z]*r[a-zA-Z]*f/,
    /(?:^|[;&|\\s])sudo\\b/,
    /(?:^|[;&|\\s])git\\s+(?:commit|push|reset|checkout\\s+--|clean|apply|rebase|merge|cherry-pick|stash\\s+(?:drop|pop|apply|clear))\\b/,
    /(?:^|[;&|\\s])(?:curl|wget|nc|ncat|ssh|scp|sftp)\\b/,
  ];
  for (const re of deniedPatterns) {
    if (re.test(cmd)) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Command blocked by Conductor reviewer verify-only policy" } }));
      process.exit(0);
    }
  }
  const normalizedCmd = cmd.replace(/\\\\/g, "/");
  if (protectedRoot && normalizedCmd.includes(protectedRoot) && /(?:>>?|\\btee\\b|\\bsed\\s+-i\\b|\\bcp\\b|\\bmv\\b|\\bchmod\\b|\\bchown\\b|\\brm\\b)/.test(normalizedCmd)) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Writing to task worktree is forbidden in verify-only reviewer mode" } }));
    process.exit(0);
  }
}
process.exit(0);
`;
}

export function buildClaudeReviewerOptions(
  sandbox: ReviewerSandboxEnvironment,
  options?: { mcpConfigPath?: string | null },
): {
  permissionMode: string;
  allowedTools?: string[];
  disallowedTools: string[];
  settingsPath: string | null;
  jsonSchema: string;
  mcpConfigPath: string | null;
  envOverrides: Record<string, string | undefined>;
} {
  if (sandbox.mode === "read_only") {
    return {
      permissionMode: "dontAsk",
      allowedTools: [
        "Read",
        "Grep",
        "Glob",
        "Bash(git diff:*)",
        "Bash(git status:*)",
        "Bash(git log:*)",
        "Bash(git show:*)",
      ],
      disallowedTools: ["Edit", "Write", "NotebookEdit"],
      settingsPath: null,
      jsonSchema: REVIEW_OUTPUT_JSON_SCHEMA_STRING,
      mcpConfigPath: null,
      envOverrides: sandbox.envOverrides,
    };
  }

  return {
    permissionMode: "dontAsk",
    disallowedTools: ["Edit", "Write", "NotebookEdit"],
    settingsPath: sandbox.claudeSettingsPath,
    jsonSchema: REVIEW_OUTPUT_JSON_SCHEMA_STRING,
    mcpConfigPath: options?.mcpConfigPath ?? null,
    envOverrides: sandbox.envOverrides,
  };
}

export function buildAgyReviewerOptions(sandbox: ReviewerSandboxEnvironment): {
  sandbox: boolean;
  skipPermissions: boolean;
  mode: string | null;
  settingsJson: string | null;
  jsonSchema: string;
  envOverrides: Record<string, string | undefined>;
} {
  if (sandbox.mode === "read_only") {
    return {
      sandbox: true,
      skipPermissions: false,
      mode: "plan",
      settingsJson: sandbox.agySettingsJson,
      jsonSchema: REVIEW_OUTPUT_JSON_SCHEMA_STRING,
      envOverrides: sandbox.envOverrides,
    };
  }

  return {
    sandbox: true,
    skipPermissions: false,
    mode: null,
    settingsJson: sandbox.agySettingsJson,
    jsonSchema: REVIEW_OUTPUT_JSON_SCHEMA_STRING,
    envOverrides: sandbox.envOverrides,
  };
}

export async function createReviewerSandboxEnvironment(options: {
  taskId: string;
  round: number;
  mode: ResolvedReviewExecutionMode;
  targetRepoDir: string;
  ephemeralWorktreePath?: string | null;
  onCleanupEphemeralWorktree?: () => void;
}): Promise<ReviewerSandboxEnvironment> {
  const safeTask = options.taskId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48);
  const suffix = crypto.randomBytes(4).toString("hex");
  const scratchDir = path.join(
    os.tmpdir(),
    `conductor-review-${safeTask}-r${options.round}-${suffix}`,
  );
  fs.mkdirSync(scratchDir, { recursive: true });

  const effectiveRepoDir = options.ephemeralWorktreePath ?? options.targetRepoDir;
  const ephemeralWorktreeUsed = Boolean(options.ephemeralWorktreePath);
  const dynamicPort = options.mode === "verify_only" ? await allocateEphemeralPort() : 0;

  // In verify_only without ephemeral worktree, run with cwd=scratchDir so workspace-write
  // OS sandboxes only allow writing inside scratchDir while keeping targetRepoDir read-only.
  const processCwd =
    options.mode === "verify_only" && !ephemeralWorktreeUsed
      ? scratchDir
      : effectiveRepoDir;

  let claudeSettingsPath: string | null = null;
  let claudeHookScriptPath: string | null = null;

  if (options.mode === "verify_only") {
    claudeHookScriptPath = path.join(scratchDir, ".conductor-review-guard.cjs");
    fs.writeFileSync(
      claudeHookScriptPath,
      buildClaudePreToolUseGuardScript(options.targetRepoDir),
      { encoding: "utf8", mode: 0o700 },
    );

    const writableRoots = ephemeralWorktreeUsed
      ? [scratchDir, effectiveRepoDir]
      : [scratchDir];
    const claudeSettings = {
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        filesystem: {
          allowWrite: writableRoots,
        },
        network: {
          allowedDomains: [],
        },
      },
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash|Edit|Write|NotebookEdit",
            hooks: [
              {
                type: "command",
                command: `node ${JSON.stringify(claudeHookScriptPath)}`,
              },
            ],
          },
        ],
      },
    };
    claudeSettingsPath = path.join(scratchDir, ".conductor-claude-review-settings.json");
    fs.writeFileSync(claudeSettingsPath, JSON.stringify(claudeSettings, null, 2), "utf8");
  }

  const agyAllow: string[] = [`read_file(${effectiveRepoDir})`];
  const agyDeny: string[] = [
    "command(rm -rf)",
    "command(sudo)",
    "command(git push)",
    "command(git commit)",
    "command(git reset)",
    "command(curl)",
    "command(wget)",
  ];
  if (options.mode === "verify_only") {
    agyAllow.push(`write_file(${scratchDir})`);
    if (!ephemeralWorktreeUsed) {
      agyDeny.push(`write_file(${options.targetRepoDir})`);
    }
  } else {
    agyDeny.push(`write_file(${options.targetRepoDir})`);
    agyDeny.push(`write_file(${scratchDir})`);
  }

  const agySettingsJson = JSON.stringify({
    enableTerminalSandbox: true,
    toolPermission: "proceed-in-sandbox",
    permissions: {
      allow: agyAllow,
      deny: agyDeny,
    },
  });

  const codexThreadSandbox: "read-only" | "workspace-write" =
    options.mode === "read_only" ? "read-only" : "workspace-write";
  const codexTurnSandboxPolicy: Record<string, unknown> =
    options.mode === "read_only"
      ? {
          type: "readOnly",
          networkAccess: false,
        }
      : {
          type: "workspaceWrite",
          writableRoots: ephemeralWorktreeUsed ? [scratchDir, effectiveRepoDir] : [scratchDir],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        };

  const envOverrides = buildReviewerScrubbedEnvOverrides({
    CONDUCTOR_REVIEW_SCRATCH_DIR: scratchDir,
    CONDUCTOR_REVIEW_REPO_DIR: effectiveRepoDir,
    ...(dynamicPort > 0 ? { PORT: String(dynamicPort) } : {}),
  });

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      options.onCleanupEphemeralWorktree?.();
    } catch {
      // ignore ephemeral worktree cleanup errors
    }
    try {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    } catch {
      // ignore scratch cleanup errors
    }
  };

  return {
    mode: options.mode,
    scratchDir,
    targetRepoDir: effectiveRepoDir,
    processCwd,
    ephemeralWorktreeUsed,
    dynamicPort,
    claudeSettingsPath,
    claudeHookScriptPath,
    agySettingsJson,
    codexThreadSandbox,
    codexTurnSandboxPolicy,
    envOverrides,
    cleanup,
  };
}
