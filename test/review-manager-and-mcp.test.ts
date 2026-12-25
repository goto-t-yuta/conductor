import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  LocalMCPServer,
  isLocalhostReviewBrowserUrl,
  reviewerBrowserMCPTools,
  settingsMCPTools,
} from "../src/main/local-mcp-server.js";
import { TaskReviewManager } from "../src/main/review/review-manager.js";
import {
  buildAgyReviewerOptions,
  buildClaudeReviewerOptions,
  createReviewerSandboxEnvironment,
} from "../src/main/review/reviewer-sandbox.js";
import { VerificationGate } from "../src/main/review/verification-gate.js";
import { StateStore } from "../src/main/state-store.js";
import { DEFAULT_CODE_REVIEW_CONFIG } from "../src/shared/review.js";
import type { AgentProvider, AgentTask, ProviderStatus } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(): string {
  const dir = makeTempDir("conductor-rev-repo-");
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const v = 1;\n", "utf8");
  git(["add", "."].length ? dir : dir, ["add", "."]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
}

function makeProviders(): Record<AgentProvider, ProviderStatus> {
  return {
    codex: {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "ok",
      models: [
        {
          id: "gpt-5.4",
          model: "gpt-5.4",
          displayName: "GPT-5.4",
          description: "",
          supportedEfforts: ["medium", "high"],
          defaultEffort: "high",
          isDefault: true,
        },
      ],
    },
    claude: {
      id: "claude",
      label: "Claude",
      available: true,
      detail: "ok",
      models: [
        {
          id: "opus",
          model: "claude-opus-4-6",
          displayName: "Opus",
          description: "",
          supportedEfforts: ["medium", "high"],
          defaultEffort: "high",
          isDefault: true,
        },
      ],
    },
    agy: {
      id: "agy",
      label: "AGY",
      available: false,
      detail: "not installed",
      models: [],
    },
  };
}

function makeTask(repoDir: string, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: overrides.id ?? "task-rev-1",
    taskNumber: overrides.taskNumber ?? 10,
    title: overrides.title ?? "Implement feature",
    summary: overrides.summary ?? "Summary",
    projectId: overrides.projectId ?? "proj-1",
    projectName: overrides.projectName ?? "demo",
    projectPath: overrides.projectPath ?? repoDir,
    worktreePath: overrides.worktreePath ?? repoDir,
    status: overrides.status ?? "running",
    provider: overrides.provider ?? "codex",
    workerPrompt: overrides.workerPrompt ?? "Implement safely",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
});

describe("Reviewer Sandbox Configuration", () => {
  it("builds strict verify_only and read_only sandbox options for Claude, AGY, and Codex", async () => {
    const repo = initGitRepo();
    const verifyEnv = await createReviewerSandboxEnvironment({
      taskId: "t1",
      round: 1,
      mode: "verify_only",
      targetRepoDir: repo,
    });
    try {
      expect(verifyEnv.processCwd).toBe(verifyEnv.scratchDir);
      expect(verifyEnv.codexThreadSandbox).toBe("workspace-write");
      expect(verifyEnv.codexTurnSandboxPolicy).toMatchObject({
        type: "workspaceWrite",
        networkAccess: false,
      });
      expect(verifyEnv.claudeSettingsPath).toBeTruthy();
      expect(fs.existsSync(verifyEnv.claudeSettingsPath!)).toBe(true);
      expect(verifyEnv.envOverrides.GH_TOKEN).toBeUndefined();
      expect("GH_TOKEN" in verifyEnv.envOverrides).toBe(true);

      const claudeOpts = buildClaudeReviewerOptions(verifyEnv);
      expect(claudeOpts.disallowedTools).toEqual(["Edit", "Write", "NotebookEdit"]);
      expect(claudeOpts.permissionMode).toBe("dontAsk");

      const agyOpts = buildAgyReviewerOptions(verifyEnv);
      expect(agyOpts.sandbox).toBe(true);
      expect(agyOpts.skipPermissions).toBe(false);
    } finally {
      verifyEnv.cleanup();
    }
    expect(fs.existsSync(verifyEnv.scratchDir)).toBe(false);
  });
});

describe("LocalMCPServer /mcp/reviewer security boundary", () => {
  it("enforces localhost-only browser_open, blocks secret:// in browser_type, and exposes only 8 browser tools", async () => {
    expect(isLocalhostReviewBrowserUrl("http://localhost:5173/dashboard")).toBe(true);
    expect(isLocalhostReviewBrowserUrl("http://127.0.0.1:3000")).toBe(true);
    expect(isLocalhostReviewBrowserUrl("https://evil.example.com")).toBe(false);
    expect(isLocalhostReviewBrowserUrl("file:///etc/passwd")).toBe(false);

    const handledCalls: string[] = [];
    const server = new LocalMCPServer(
      [],
      async () => ({ text: "{}" }),
      {
        reviewerEndpoint: {
          tools: reviewerBrowserMCPTools(),
          handler: async (name) => {
            handledCalls.push(name);
            return { text: JSON.stringify({ ok: true, tool: name }) };
          },
          validateToken: (token) =>
            token === "valid-rev-token"
              ? { token, taskId: "t1", round: 1, issuedAt: Date.now() }
              : null,
        },
      },
    );

    await server.start();
    try {
      const reviewerUrl = server.getReviewerUrl({
        taskId: "t1",
        round: 1,
        token: "valid-rev-token",
      })!;

      // 1. tools/list returns ONLY the 8 browser tools
      const listRes = await fetch(reviewerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listJson.result.tools).toHaveLength(8);
      expect(listJson.result.tools.map((t) => t.name)).not.toContain("list_credentials");
      expect(listJson.result.tools.map((t) => t.name)).not.toContain("start_worker");

      // 2. External URL blocked on browser_open
      const blockedUrlRes = await fetch(reviewerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "browser_open", arguments: { url: "https://example.com" } },
        }),
      });
      const blockedUrlJson = (await blockedUrlRes.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      expect(blockedUrlJson.result.isError).toBe(true);
      expect(blockedUrlJson.result.content[0].text).toContain("forbidden_url");

      // 3. secret:// blocked on browser_type
      const blockedSecretRes = await fetch(reviewerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "browser_type",
            arguments: { target: "#pw", text: "secret://prod_admin" },
          },
        }),
      });
      const blockedSecretJson = (await blockedSecretRes.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      expect(blockedSecretJson.result.isError).toBe(true);
      expect(blockedSecretJson.result.content[0].text).toContain("forbidden_secret_ref");

      // 4. Localhost URL permitted
      const allowedRes = await fetch(reviewerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "browser_open", arguments: { url: "http://127.0.0.1:4173" } },
        }),
      });
      const allowedJson = (await allowedRes.json()) as { result: { isError: boolean } };
      expect(allowedJson.result.isError).toBe(false);
      expect(handledCalls).toEqual(["browser_open"]);

      // 5. Invalid token rejected with 403
      const badTokenUrl = server.getReviewerUrl({
        taskId: "t1",
        round: 1,
        token: "wrong-token",
      })!;
      const badRes = await fetch(badTokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }),
      });
      expect(badRes.status).toBe(403);
    } finally {
      await server.stop();
    }
  });
});

describe("TaskReviewManager behavior", () => {
  it("fast-fails deterministic gate during auto-review with 0 LLM calls", async () => {
    const repo = initGitRepo();
    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 2;\n", "utf8");

    const llmExecutor = vi.fn();
    const gate = new VerificationGate({
      commandRunner: async ({ command }) => ({
        command,
        exitCode: 1,
        durationMs: 10,
        passed: false,
        outputTail: "test failed",
      }),
    });

    const mgr = new TaskReviewManager({
      verificationGate: gate,
      executeReviewer: llmExecutor,
      getProviders: makeProviders,
      getPreferredLanguage: () => "ja",
    });

    const res = await mgr.runReviewRound({
      task: makeTask(repo),
      config: { ...DEFAULT_CODE_REVIEW_CONFIG, enabled: true, verifyCommands: ["pnpm test"] },
      trigger: "auto_post_worker",
      roundNumber: 1,
      targetDir: repo,
      isPostLand: false,
    });

    expect(res.outcome).toBe("gate_failed");
    expect(llmExecutor).not.toHaveBeenCalled();
  });

  it("retries JSON formatting once on invalid output and detects forbidden worktree write violations", async () => {
    const repo = initGitRepo();
    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 2;\n", "utf8");

    let callCount = 0;
    const gate = new VerificationGate({ commandRunner: vi.fn() });
    const mgr = new TaskReviewManager({
      verificationGate: gate,
      executeReviewer: async (_req, cb) => {
        callCount += 1;
        if (callCount === 1) {
          // Simulate a rogue reviewer mutating a file in repo + returning non-JSON text
          fs.writeFileSync(path.join(repo, "src", "rogue.ts"), "bad\n", "utf8");
          cb.onComplete({ ok: true, finalText: "Looks good overall!" });
        } else {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "approve",
              summary: "Repaired clean JSON output",
              checked_criteria: ["Logic"],
              findings: [],
            }),
          });
        }
        return { cancel: () => {} };
      },
      getProviders: makeProviders,
      getPreferredLanguage: () => "ja",
    });

    const res = await mgr.runReviewRound({
      task: makeTask(repo),
      config: { ...DEFAULT_CODE_REVIEW_CONFIG, enabled: true },
      trigger: "manual_ui",
      roundNumber: 1,
      targetDir: repo,
      isPostLand: false,
    });

    expect(callCount).toBe(2);
    expect(res.outcome).toBe("approved");
    expect(res.round?.violationPaths).toContain("src/rogue.ts");
  });
});

describe("ConductorController end-to-end review lifecycle & Land gate", () => {
  function makeFakeBrowser(): BrowserManager {
    return {
      getTabs: () => [],
      getActiveTabId: () => null,
      getActiveTab: () => null,
      isPickingElement: () => false,
      restore: () => {},
    } as unknown as BrowserManager;
  }

  it("runs auto-review -> auto-fix blocker loop -> approve -> Auto-Land, and enforces block_on_blocker Land gate", async () => {
    const dataDir = makeTempDir("conductor-rev-data-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let workerTurnCount = 0;
    let reviewCallCount = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          // Modify a file in the task worktree on each worker turn
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 1};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-1");
            callbacks.onComplete?.({
              ok: true,
              finalText: `Turn ${workerTurnCount} done`,
            });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          if (reviewCallCount === 1) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Blocker found in Round 1",
                checked_criteria: ["Value check"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Wrong value exported",
                    description: "v must be 3",
                    evidence: "Observed v === 2 instead of expected v === 3 in src/index.ts:1",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "approve",
                summary: "Fix verified in Round 2",
                checked_criteria: ["Value check"],
                findings: [],
              }),
            });
          }
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    const project = controller.registerProject(repo, "demo");
    expect(project).toBeTruthy();

    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    // Start worker via internal MCP tool handler
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Fix v",
      prompt: "Set v to 3",
      provider: "claude",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for Worker R1 -> Review R1 (blocker) -> Worker R2 (fix) -> Review R2 (approve) -> Auto-Land!
    for (let i = 0; i < 80; i += 1) {
      const snap = controller.getSnapshot();
      const t = snap.tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.landStatus === "landed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(workerTurnCount).toBe(2);
    expect(reviewCallCount).toBe(2);
    expect(finalTask.reviewSummary?.status).toBe("approved");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(1);
    expect(finalTask.landStatus).toBe("landed");
    expect(finalTask.status).toBe("needs_review");

    // Verify get_task_review MCP returns structured round detail
    const revDetailRes = await mcpHandler("get_task_review", { task_id: taskId });
    const revDetail = JSON.parse(revDetailRes.text) as {
      ok: boolean;
      review_summary: { status: string };
      round: { round: number; verdict: string };
    };
    expect(revDetail.ok).toBe(true);
    expect(revDetail.review_summary.status).toBe("approved");
    expect(revDetail.round.round).toBe(2);
    expect(revDetail.round.verdict).toBe("approve");

    // Verify settings MCP supports code_review section
    const getSettingsRes = await mcpHandler("get_settings", { section: "code_review" });
    const settingsPayload = JSON.parse(getSettingsRes.text) as {
      ok: boolean;
      settings: { code_review: { enabled: boolean; land_gate_policy: string } };
    };
    expect(settingsPayload.ok).toBe(true);
    expect(settingsPayload.settings.code_review.enabled).toBe(true);
    expect(settingsPayload.settings.code_review.land_gate_policy).toBe("block_on_blocker");

    await controller.shutdown();
  });

  it("blocks manual landTask when landGatePolicy=block_on_blocker and unblocks after dismissing blocker", async () => {
    const dataDir = makeTempDir("conductor-rev-gate-land-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      reviewerExecutor: async (_req, cb) => {
        cb.onComplete({
          ok: true,
          finalText: JSON.stringify({
            verdict: "request_changes",
            summary: "Blocker present",
            checked_criteria: [],
            findings: [
              {
                severity: "blocker",
                category: "security",
                confidence: "high",
                file: "src/index.ts",
                start_line: 1,
                end_line: 1,
                title: "Unsafe export",
                description: "Security issue",
                evidence: "Concrete evidence of unsafe behavior at src/index.ts line 1.",
                verification_method: "static_analysis",
                verified_by_execution: false,
              },
            ],
          }),
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: false,
      landGatePolicy: "block_on_blocker",
    });

    // Inject a non-running task with a change in repo
    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 999;\n", "utf8");
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const created = await mcpHandler("create_task", {
      project_name: "demo",
      title: "Security check",
      summary: "Check",
    });
    const createdParsed = JSON.parse(created.text) as { id?: string; task?: { id: string } };
    const taskId = createdParsed.task?.id ?? createdParsed.id!;

    // Trigger manual review
    const runRes = await controller.runTaskReview(taskId, { trigger: "manual_ui" });
    expect(runRes.ok).toBe(true);

    for (let i = 0; i < 60; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t?.reviewSummary?.status === "changes_requested") break;
      await new Promise((r) => setTimeout(r, 20));
    }

    const blockedLand = await controller.landTask(taskId);
    expect(blockedLand.ok).toBe(false);
    expect(blockedLand.errorCode).toBe("review_blocker");
    expect(blockedLand.activeBlockerCount).toBe(1);

    // Dismiss the blocker -> activeBlockerCount becomes 0 and status becomes approved
    const dismissRes = controller.dismissReviewFinding(taskId, "F-r1-01", "Intentional");
    expect(dismissRes.ok).toBe(true);
    const updatedTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(updatedTask.reviewSummary?.activeBlockerCount).toBe(0);
    expect(updatedTask.reviewSummary?.status).toBe("approved");

    await controller.shutdown();
  });

  it("persists fixed reviewer provider/model/effort across reloads and passes them to reviewerExecutor", async () => {
    const dataDir = makeTempDir("conductor-rev-fixed-model-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);
    const seenRequests: Array<{ provider: AgentProvider; model: string | null; effort: string | null }> = [];

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      reviewerExecutor: async (req, cb) => {
        seenRequests.push({
          provider: req.provider,
          model: req.model,
          effort: req.effort,
        });
        cb.onComplete({
          ok: true,
          finalText: JSON.stringify({
            verdict: "approve",
            summary: "Looks good",
            checked_criteria: ["All"],
            findings: [],
          }),
        });
        return { cancel: () => {} };
      },
    });

    // Inject known available providers so fixed claude selection resolves deterministically
    (
      controller as unknown as { providers: Record<AgentProvider, ProviderStatus> }
    ).providers = {
      ...makeProviders(),
      claude: {
        id: "claude",
        label: "Claude",
        available: true,
        detail: "ok",
        models: [
          {
            id: "opus",
            model: "claude-opus-4-6",
            displayName: "Claude Opus 4.6",
            description: "",
            supportedEfforts: ["low", "medium", "high", "max"],
            defaultEffort: "high",
            isDefault: true,
          },
        ],
      },
    };

    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: false,
      modelStrategy: "fixed",
      reviewerProvider: "claude",
      reviewerModel: "claude-opus-4-6",
      reviewerEffort: "max",
    });

    // Verify persistence via a fresh StateStore load
    const reloaded = new StateStore(dataDir).load();
    expect(reloaded.codeReviewConfig?.modelStrategy).toBe("fixed");
    expect(reloaded.codeReviewConfig?.reviewerProvider).toBe("claude");
    expect(reloaded.codeReviewConfig?.reviewerModel).toBe("claude-opus-4-6");
    expect(reloaded.codeReviewConfig?.reviewerEffort).toBe("max");

    // Verify changing reviewerProvider without reviewerModel clears stale model ID
    const switchedProvider = controller.setCodeReviewConfig({ reviewerProvider: "codex" });
    expect(switchedProvider.reviewerProvider).toBe("codex");
    expect(switchedProvider.reviewerModel).toBeNull();

    // Restore fixed Claude Opus max and execute a manual review
    controller.setCodeReviewConfig({
      modelStrategy: "fixed",
      reviewerProvider: "claude",
      reviewerModel: "claude-opus-4-6",
      reviewerEffort: "max",
    });

    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 42;\n", "utf8");
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const created = await mcpHandler("create_task", {
      project_name: "demo",
      title: "Fixed model review check",
      summary: "Check fixed reviewer model propagation",
    });
    const createdParsed = JSON.parse(created.text) as { id?: string; task?: { id: string } };
    const taskId = createdParsed.task?.id ?? createdParsed.id!;

    const runRes = await controller.runTaskReview(taskId, { trigger: "manual_ui" });
    expect(runRes.ok).toBe(true);

    for (let i = 0; i < 60; i += 1) {
      if (seenRequests.length > 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(seenRequests).toEqual([
      {
        provider: "claude",
        model: "claude-opus-4-6",
        effort: "max",
      },
    ]);

    await controller.shutdown();
  });

  it("continues auto-fix up to maxFixIterations even when blocker count stays the same or changes to a different blocker", async () => {
    const dataDir = makeTempDir("conductor-rev-no-early-stall-approve-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let workerTurnCount = 0;
    let reviewCallCount = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 1};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-no-stall");
            callbacks.onComplete?.({
              ok: true,
              finalText: `Turn ${workerTurnCount} done`,
            });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          if (reviewCallCount === 1) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Round 1 blocker A",
                checked_criteria: ["Check A"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Blocker A",
                    description: "First issue",
                    evidence: "Observed issue A at src/index.ts:1 during execution.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else if (reviewCallCount === 2) {
            // Same blocker count (1) with a different blocker — must NOT stop early
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Round 2 blocker B",
                checked_criteria: ["Check B"],
                findings: [
                  {
                    severity: "blocker",
                    category: "edge_case",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Blocker B",
                    description: "Second issue exposed after fixing A",
                    evidence: "Observed issue B at src/index.ts:1 during execution.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "approve",
                summary: "All blockers resolved in Round 3",
                checked_criteria: ["Check A", "Check B"],
                findings: [],
              }),
            });
          }
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Resolve chained blockers",
      prompt: "Implement feature",
      provider: "claude",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for Worker 1 -> Review 1 -> Fix 1 -> Review 2 -> Fix 2 -> Review 3 (approve) -> Auto-Land
    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.landStatus === "landed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(workerTurnCount).toBe(3);
    expect(reviewCallCount).toBe(3);
    expect(finalTask.reviewSummary?.status).toBe("approved");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(2);
    expect(finalTask.reviewSummary?.maxFixIterations).toBe(2);
    expect(finalTask.reviewSummary?.escalationReason).toBeNull();
    expect(finalTask.landStatus).toBe("landed");

    await controller.shutdown();
  });

  it("escalates with max_iterations only after exhausting maxFixIterations even when blockers increase or repeat", async () => {
    const dataDir = makeTempDir("conductor-rev-max-iter-escalate-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let workerTurnCount = 0;
    let reviewCallCount = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 10};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-max-iter");
            callbacks.onComplete?.({
              ok: true,
              finalText: `Turn ${workerTurnCount} done`,
            });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          const findings =
            reviewCallCount === 1
              ? [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Persistent crash",
                    description: "Crash on init",
                    evidence: "Reproduced crash on init at src/index.ts:1.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ]
              : [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Persistent crash",
                    description: "Crash on init",
                    evidence: "Reproduced crash on init at src/index.ts:1.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                  {
                    severity: "blocker",
                    category: "security",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Additional blocker",
                    description: "Blocker count increased from 1 to 2",
                    evidence: "Reproduced additional blocker at src/index.ts:1.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ];

          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: `Still failing in Round ${reviewCallCount}`,
              checked_criteria: ["Crash check"],
              findings,
            }),
          });
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Unresolved blockers",
      prompt: "Attempt fix",
      provider: "claude",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for Worker 1 -> Review 1 -> Fix 1 -> Review 2 (2 blockers, must continue) -> Fix 2 -> Review 3 -> escalated
    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "escalated") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(workerTurnCount).toBe(3);
    expect(reviewCallCount).toBe(3);
    expect(finalTask.status).toBe("needs_review");
    expect(finalTask.reviewSummary?.status).toBe("escalated");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(2);
    expect(finalTask.reviewSummary?.maxFixIterations).toBe(2);
    expect(finalTask.reviewSummary?.escalationReason).toBe("max_iterations");
    expect(finalTask.reviewSummary?.activeBlockerCount).toBe(2);
    expect(finalTask.landStatus).not.toBe("landed");

    await controller.shutdown();
  });

  it("preserves legacy persisted escalationReason='stalled' when reloading state", () => {
    const dataDir = makeTempDir("conductor-rev-legacy-stalled-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);
    const legacyTask = makeTask(repo, {
      id: "task-legacy-stalled",
      status: "needs_review",
      reviewSummary: {
        status: "escalated",
        latestRound: 2,
        fixIterationsUsed: 1,
        maxFixIterations: 2,
        activeBlockerCount: 1,
        warningCount: 0,
        nitCount: 0,
        lastVerdict: "request_changes",
        escalationReason: "stalled",
        updatedAt: "2026-12-21T00:00:00.000Z",
      },
    });
    store.save({
      ...store.load(),
      tasks: [legacyTask],
    });

    const reloaded = new StateStore(dataDir).load();
    const found = reloaded.tasks.find((t) => t.id === "task-legacy-stalled");
    expect(found?.reviewSummary?.status).toBe("escalated");
    expect(found?.reviewSummary?.escalationReason).toBe("stalled");
  });

  it("transitions to error (not max_iterations) and preserves the reason when auto-fix dispatch returns ok:false", async () => {
    const dataDir = makeTempDir("conductor-rev-autofix-send-fail-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker found on Codex task without thread",
              checked_criteria: ["Null check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Broken export",
                  description: "Value is wrong",
                  evidence: "Reproduced wrong exported value in src/index.ts:1.",
                  verification_method: "repro_execution",
                  verified_by_execution: true,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: false,
      autoFixBlockers: true,
      maxFixIterations: 2,
    });

    // Codex task without workerThreadId -> sendToTaskWorker returns { ok: false, error: "Worker thread not found" }
    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 500;\n", "utf8");
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const created = await mcpHandler("create_task", {
      project_name: "demo",
      title: "Codex missing thread",
      summary: "Check dispatch failure handling",
      provider: "codex",
    });
    const createdParsed = JSON.parse(created.text) as { id?: string; task?: { id: string } };
    const taskId = createdParsed.task?.id ?? createdParsed.id!;

    const runRes = await controller.runTaskReview(taskId, {
      trigger: "manual_ui",
      autoFix: true,
    });
    expect(runRes.ok).toBe(true);

    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "error") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(finalTask.status).toBe("needs_review");
    expect(finalTask.reviewSummary?.status).toBe("error");
    expect(finalTask.reviewSummary?.escalationReason).toBe("error");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(0);
    expect(finalTask.reviewSummary?.activeBlockerCount).toBe(1);

    const detail = controller.getTaskReviewDetail(taskId);
    expect(detail?.errorMessage).toContain("Worker thread not found");
    expect(
      finalTask.activities.some(
        (a) => a.kind === "error" && Boolean(a.detail?.includes("Worker thread not found")),
      ),
    ).toBe(true);

    await controller.shutdown();
  });

  it("returns changes_requested (not escalated/max_iterations) for post-land review even when autoFix=true", async () => {
    const dataDir = makeTempDir("conductor-rev-post-land-autofix-");
    const repo = initGitRepo();
    fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 777;\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "landed commit"]);
    const landedCommit = git(repo, ["rev-parse", "HEAD"]);

    const store = new StateStore(dataDir);
    const postLandTask = makeTask(repo, {
      id: "task-post-land-1",
      status: "needs_review",
      worktreePath: undefined,
      landStatus: "landed",
      landedCommit,
    });
    store.save({
      ...store.load(),
      tasks: [postLandTask],
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker detected in post-land commit",
              checked_criteria: ["Post-land check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Post-land defect",
                  description: "Defect in landed commit",
                  evidence: "Verified defect in landed commit src/index.ts:1.",
                  verification_method: "static_analysis",
                  verified_by_execution: false,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: false,
      autoFixBlockers: true,
      maxFixIterations: 2,
    });

    const runRes = await controller.runTaskReview("task-post-land-1", {
      trigger: "manual_ui",
      autoFix: true,
    });
    expect(runRes.ok).toBe(true);

    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === "task-post-land-1");
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "changes_requested") {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === "task-post-land-1")!;
    expect(finalTask.status).toBe("needs_review");
    expect(finalTask.reviewSummary?.status).toBe("changes_requested");
    expect(finalTask.reviewSummary?.escalationReason).toBe("auto_fix_disabled");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(0);
    expect(finalTask.reviewSummary?.activeBlockerCount).toBe(1);

    await controller.shutdown();
  });

  it("recovers from thrown sendToTaskWorker exception by transitioning out of fixing into error with preserved cause", async () => {
    const dataDir = makeTempDir("conductor-rev-autofix-throw-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let workerTurnCount = 0;
    let reviewCallCount = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 100};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-throw-test");
            callbacks.onComplete?.({
              ok: true,
              finalText: `Turn ${workerTurnCount} done`,
            });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: `Blocker in round ${reviewCallCount}`,
              checked_criteria: ["Check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: `Blocker R${reviewCallCount}`,
                  description: "Needs fix",
                  evidence: "Reproduced blocker at src/index.ts:1.",
                  verification_method: "repro_execution",
                  verified_by_execution: true,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    // Fail the 2nd auto-fix dispatch with a thrown exception
    const origSend = controller.sendToTaskWorker.bind(controller);
    let fixSendAttempts = 0;
    vi.spyOn(controller, "sendToTaskWorker").mockImplementation(async (taskIdOrCode, prompt, opts) => {
      if (opts?.preserveReviewFixLoop) {
        fixSendAttempts += 1;
        if (fixSendAttempts === 2) {
          throw new Error("fixture worker connection refused");
        }
      }
      return origSend(taskIdOrCode, prompt, opts);
    });

    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Auto-fix dispatch throw test",
      prompt: "Implement",
      provider: "claude",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for Worker 1 -> Review 1 -> Fix 1 -> Review 2 -> Fix 2 throws -> error state
    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "error") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(workerTurnCount).toBe(2);
    expect(reviewCallCount).toBe(2);
    expect(fixSendAttempts).toBe(2);
    expect(finalTask.status).toBe("needs_review");
    expect(finalTask.reviewSummary?.status).toBe("error");
    expect(finalTask.reviewSummary?.escalationReason).toBe("error");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(1);
    expect(finalTask.reviewSummary?.maxFixIterations).toBe(2);

    const detail = controller.getTaskReviewDetail(taskId, 2);
    expect(detail?.errorMessage).toContain("fixture worker connection refused");
    expect(
      finalTask.activities.some(
        (a) =>
          a.kind === "error" &&
          Boolean(a.detail?.includes("fixture worker connection refused")),
      ),
    ).toBe(true);

    await controller.shutdown();
  });

  it("ignores delayed auto-fix dispatch failure after stopTaskWorker and subsequent approved re-review (F-r2-01)", async () => {
    const dataDir = makeTempDir("conductor-rev-stale-dispatch-r2-01-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let reviewCallCount = 0;
    let rejectPendingFixDispatch!: (err: Error) => void;
    let dispatchStartedResolve!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      dispatchStartedResolve = resolve;
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 201;\n", "utf8");
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-r2-01");
            callbacks.onComplete?.({ ok: true, finalText: "Initial turn done" });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          if (reviewCallCount === 1) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Blocker in R1",
                checked_criteria: ["Check"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "R1 blocker",
                    description: "Needs fix",
                    evidence: "Reproduced blocker in R1 at src/index.ts:1.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "approve",
                summary: "Clean approval in R2",
                checked_criteria: ["Check"],
                findings: [],
              }),
            });
          }
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    const origSend = controller.sendToTaskWorker.bind(controller);
    vi.spyOn(controller, "sendToTaskWorker").mockImplementation(async (taskIdOrCode, prompt, opts) => {
      if (opts?.preserveReviewFixLoop) {
        dispatchStartedResolve();
        return await new Promise((_resolve, reject) => {
          rejectPendingFixDispatch = reject;
        });
      }
      return origSend(taskIdOrCode, prompt, opts);
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Stale dispatch test",
      prompt: "Implement",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait until R1 auto-fix dispatch is in flight
    await dispatchStarted;

    // User stops the task and triggers a fresh manual re-review (R2 -> approve)
    await controller.stopTaskWorker(taskId);
    const rerunRes = await controller.runTaskReview(taskId, { trigger: "manual_ui" });
    expect(rerunRes.ok).toBe(true);

    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t?.reviewSummary?.status === "approved" && t.reviewSummary.latestRound === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const beforeLateFail = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(beforeLateFail.reviewSummary?.status).toBe("approved");
    expect(beforeLateFail.reviewSummary?.latestRound).toBe(2);

    // Now the stale R1 auto-fix dispatch finally fails
    rejectPendingFixDispatch(new Error("late stale connection reset"));
    await new Promise((r) => setTimeout(r, 60));

    const afterLateFail = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(afterLateFail.reviewSummary?.status).toBe("approved");
    expect(afterLateFail.reviewSummary?.latestRound).toBe(2);
    expect(afterLateFail.reviewSummary?.escalationReason).toBeNull();
    expect(controller.getTaskReviewDetail(taskId, 2)?.verdict).toBe("approve");

    await controller.shutdown();
  });

  it("preserves dismissed blocker state when an in-flight auto-fix dispatch fails (F-r2-02)", async () => {
    const dataDir = makeTempDir("conductor-rev-dismiss-race-r2-02-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let failPendingFixDispatch!: () => void;
    let dispatchStartedResolve!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      dispatchStartedResolve = resolve;
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 202;\n", "utf8");
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-r2-02");
            callbacks.onComplete?.({ ok: true, finalText: "Initial turn done" });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker in R1",
              checked_criteria: ["Check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Dismissable blocker",
                  description: "Actually intentional",
                  evidence: "Reproduced at src/index.ts:1 for dismiss race test.",
                  verification_method: "repro_execution",
                  verified_by_execution: true,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    const origSend = controller.sendToTaskWorker.bind(controller);
    vi.spyOn(controller, "sendToTaskWorker").mockImplementation(async (taskIdOrCode, prompt, opts) => {
      if (opts?.preserveReviewFixLoop) {
        dispatchStartedResolve();
        return await new Promise((resolve) => {
          failPendingFixDispatch = () => resolve({ ok: false, error: "startTurn failed" });
        });
      }
      return origSend(taskIdOrCode, prompt, opts);
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Dismiss race test",
      prompt: "Implement",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    await dispatchStarted;

    // Dismiss the blocker while auto-fix dispatch is still awaiting
    const dismissRes = controller.dismissReviewFinding(taskId, "F-r1-01", "Intentional behavior");
    expect(dismissRes.ok).toBe(true);

    // Now the dispatch fails
    failPendingFixDispatch();
    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "error") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    const round1 = controller.getTaskReviewDetail(taskId, 1)!;
    expect(round1.findings[0].dismissed).toBe(true);
    expect(round1.findings[0].dismissReason).toBe("Intentional behavior");
    expect(round1.errorMessage).toContain("startTurn failed");
    expect(finalTask.reviewSummary?.activeBlockerCount).toBe(0);

    // Because activeBlockerCount remains 0, manual landTask under block_on_blocker is NOT blocked
    const landRes = await controller.landTask(taskId);
    expect(landRes.ok).toBe(true);

    await controller.shutdown();
  });

  it("proceeds with Auto-Land and records warnings under landGatePolicy=warn on max_iterations, gate_failed, review error, and dispatch error", async () => {
    expect(DEFAULT_CODE_REVIEW_CONFIG.landGatePolicy).toBe("warn");
    expect(DEFAULT_CODE_REVIEW_CONFIG.onReviewError).toBe("warn_and_continue");

    // 1) max_iterations reached with blockers remaining -> Auto-Land proceeds with warning
    {
      const dataDir = makeTempDir("conductor-rev-warn-max-iter-");
      const repo = initGitRepo();
      const store = new StateStore(dataDir);
      let workerTurns = 0;
      let reviewCalls = 0;

      const controller = new ConductorController({
        store,
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            workerTurns += 1;
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), `export const v = ${workerTurns + 300};\n`, "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.("claude-warn-1");
              callbacks.onComplete?.({ ok: true, finalText: `Turn ${workerTurns} done` });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        reviewerExecutor: async (_req, cb) => {
          reviewCalls += 1;
          queueMicrotask(() => {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: `Remaining blocker R${reviewCalls}`,
                checked_criteria: ["Check"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Persistent bug",
                    description: "Still present",
                    evidence: "Reproduced persistent bug at src/index.ts:1.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          });
          return { cancel: () => {} };
        },
        verifyCommandRunner: async ({ command }) => ({
          command,
          exitCode: 0,
          durationMs: 5,
          passed: true,
          outputTail: "ok",
        }),
      });

      controller.registerProject(repo, "demo");
      controller.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: true,
        autoFixBlockers: true,
        maxFixIterations: 1,
        verifyCommands: ["echo ok"],
        landGatePolicy: "warn",
      });
      controller.setWorkerProvider("claude");

      const mcpHandler = (
        controller as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(controller);
      const startRes = await mcpHandler("start_worker", {
        project_name: "demo",
        title: "Warn mode max_iterations",
        prompt: "Implement",
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      for (let i = 0; i < 120; i += 1) {
        const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "needs_review" && t.landStatus === "landed") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(workerTurns).toBe(2);
      expect(reviewCalls).toBe(2);
      expect(finalTask.reviewSummary?.status).toBe("escalated");
      expect(finalTask.reviewSummary?.escalationReason).toBe("max_iterations");
      expect(finalTask.reviewSummary?.activeBlockerCount).toBe(1);
      expect(finalTask.landStatus).toBe("landed");
      expect(
        controller
          .getSnapshot()
          .messages.some((m) => m.text.includes("警告付きで続行")),
      ).toBe(true);

      await controller.shutdown();
    }

    // 2) gate_failed under warn -> Auto-Land proceeds with warning after fix iterations exhausted
    {
      const dataDir = makeTempDir("conductor-rev-warn-gate-fail-");
      const repo = initGitRepo();
      const store = new StateStore(dataDir);
      let workerTurns = 0;

      const controller = new ConductorController({
        store,
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            workerTurns += 1;
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), `export const v = ${workerTurns + 400};\n`, "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.("claude-warn-gate");
              callbacks.onComplete?.({ ok: true, finalText: `Turn ${workerTurns} done` });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        verifyCommandRunner: async ({ command }) => ({
          command,
          exitCode: 1,
          durationMs: 5,
          passed: false,
          outputTail: "deterministic check failed",
        }),
      });

      controller.registerProject(repo, "demo");
      controller.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: true,
        autoFixBlockers: true,
        maxFixIterations: 1,
        verifyCommands: ["pnpm test"],
        landGatePolicy: "warn",
      });
      controller.setWorkerProvider("claude");

      const mcpHandler = (
        controller as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(controller);
      const startRes = await mcpHandler("start_worker", {
        project_name: "demo",
        title: "Warn mode gate_failed",
        prompt: "Implement",
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      for (let i = 0; i < 120; i += 1) {
        const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "needs_review" && t.landStatus === "landed") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(workerTurns).toBe(2);
      expect(finalTask.reviewSummary?.escalationReason).toBe("gate_failed");
      expect(finalTask.landStatus).toBe("landed");

      await controller.shutdown();
    }

    // 3) review execution error under warn (even with legacy onReviewError="block_autoland") -> Auto-Land proceeds
    {
      const dataDir = makeTempDir("conductor-rev-warn-review-error-");
      const repo = initGitRepo();
      const store = new StateStore(dataDir);

      const controller = new ConductorController({
        store,
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 505;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.("claude-warn-err");
              callbacks.onComplete?.({ ok: true, finalText: "Done" });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        reviewerExecutor: async (_req, cb) => {
          queueMicrotask(() => {
            cb.onComplete({ ok: false, finalText: "", errorMessage: "Reviewer CLI timed out" });
          });
          return { cancel: () => {} };
        },
        verifyCommandRunner: async ({ command }) => ({
          command,
          exitCode: 0,
          durationMs: 5,
          passed: true,
          outputTail: "ok",
        }),
      });

      controller.registerProject(repo, "demo");
      controller.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: true,
        autoFixBlockers: true,
        maxFixIterations: 2,
        verifyCommands: ["echo ok"],
        landGatePolicy: "warn",
        onReviewError: "block_autoland",
      });
      controller.setWorkerProvider("claude");

      const mcpHandler = (
        controller as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(controller);
      const startRes = await mcpHandler("start_worker", {
        project_name: "demo",
        title: "Warn mode review error",
        prompt: "Implement",
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      for (let i = 0; i < 120; i += 1) {
        const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "needs_review" && t.landStatus === "landed") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(finalTask.reviewSummary?.status).toBe("error");
      expect(finalTask.reviewSummary?.escalationReason).toBe("error");
      expect(finalTask.landStatus).toBe("landed");

      await controller.shutdown();
    }

    // 4) auto-fix dispatch failure under warn -> records error cause and still proceeds with Auto-Land
    {
      const dataDir = makeTempDir("conductor-rev-warn-dispatch-error-");
      const repo = initGitRepo();
      const store = new StateStore(dataDir);

      const controller = new ConductorController({
        store,
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 606;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.("claude-warn-dispatch-err");
              callbacks.onComplete?.({ ok: true, finalText: "Done" });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        reviewerExecutor: async (_req, cb) => {
          queueMicrotask(() => {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Blocker before dispatch failure",
                checked_criteria: ["Check"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Bug before dispatch fail",
                    description: "Needs fix",
                    evidence: "Reproduced bug at src/index.ts:1 before dispatch fail.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          });
          return { cancel: () => {} };
        },
        verifyCommandRunner: async ({ command }) => ({
          command,
          exitCode: 0,
          durationMs: 5,
          passed: true,
          outputTail: "ok",
        }),
      });

      const origSend = controller.sendToTaskWorker.bind(controller);
      vi.spyOn(controller, "sendToTaskWorker").mockImplementation(async (taskIdOrCode, prompt, opts) => {
        if (opts?.preserveReviewFixLoop) {
          throw new Error("dispatch socket closed");
        }
        return origSend(taskIdOrCode, prompt, opts);
      });

      controller.registerProject(repo, "demo");
      controller.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: true,
        autoFixBlockers: true,
        maxFixIterations: 2,
        verifyCommands: ["echo ok"],
        landGatePolicy: "warn",
      });
      controller.setWorkerProvider("claude");

      const mcpHandler = (
        controller as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(controller);
      const startRes = await mcpHandler("start_worker", {
        project_name: "demo",
        title: "Warn mode dispatch error",
        prompt: "Implement",
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      for (let i = 0; i < 120; i += 1) {
        const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "needs_review" && t.landStatus === "landed") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(finalTask.reviewSummary?.status).toBe("error");
      expect(finalTask.reviewSummary?.escalationReason).toBe("error");
      expect(controller.getTaskReviewDetail(taskId, 1)?.errorMessage).toContain(
        "dispatch socket closed",
      );
      expect(finalTask.landStatus).toBe("landed");

      await controller.shutdown();
    }
  });

  it("allows manual landTask with warning when landGatePolicy=warn even with unresolved blockers", async () => {
    const dataDir = makeTempDir("conductor-rev-warn-manual-land-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 888;\n", "utf8");
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-warn-manual");
            callbacks.onComplete?.({ ok: true, finalText: "Done" });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker present",
              checked_criteria: ["Check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Unresolved manual land blocker",
                  description: "Still present",
                  evidence: "Confirmed unresolved blocker at src/index.ts:1.",
                  verification_method: "static_analysis",
                  verified_by_execution: false,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: false,
      landGatePolicy: "warn",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Manual warn land",
      prompt: "Change v",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for worker completion (no auto-land, no auto-review)
    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // Run manual review -> produces 1 active blocker
    const revRes = await controller.runTaskReview(taskId, { trigger: "manual_ui" });
    expect(revRes.ok).toBe(true);
    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t?.reviewSummary?.status === "changes_requested") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // Manual landTask succeeds WITHOUT overrideReviewBlocker and returns reviewWarning
    const landRes = await controller.landTask(taskId);
    expect(landRes.ok).toBe(true);
    expect(landRes.action).toBe("landed");
    expect(landRes.activeBlockerCount).toBe(1);
    expect(landRes.reviewWarning).toContain("未解消 Blocker");

    await controller.shutdown();
  });

  it("carries the latest full report as rewrite source across multi-round auto-fix turns and keeps finalReport updated to the latest rewritten report", async () => {
    const dataDir = makeTempDir("conductor-rev-report-carryover-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const seenWorkerPrompts: string[] = [];
    let workerTurnCount = 0;
    let reviewCallCount = 0;

    // Make Round 1 report longer than DEFAULT_TASK_COMPLETION_EXCERPT_CHARS (420)
    // to prove the full previous finalReport (not the 420-char excerpt) is passed as material.
    const r1TailMarker = "R1_FULL_REPORT_TAIL_MARKER_AFTER_500_CHARS";
    const r1Report = `## 結論 (Round 1)\n元タスクを実装しました。\n${"詳細説明テキスト。".repeat(60)}\n${r1TailMarker}`;
    const r2Report =
      "## 結論 (Round 2 最新版)\n元タスク実装に加え Blocker A を修正しました。テスト 12/12 成功。R2_UPDATED_MARKER";
    const r3Report =
      "## 結論 (Round 3 最終版)\n元タスク実装に加え Blocker A/B を修正し最新状態へ統合しました。テスト 14/14 成功。R3_FINAL_MARKER";

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          seenWorkerPrompts.push(opts.prompt);
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 1};\n`,
            "utf8",
          );
          const turnReport =
            workerTurnCount === 1 ? r1Report : workerTurnCount === 2 ? r2Report : r3Report;
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-report-carryover");
            callbacks.onComplete?.({ ok: true, finalText: turnReport });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          if (reviewCallCount === 1) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Round 1 blocker A",
                checked_criteria: ["Check A"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Blocker A",
                    description: "Fix A",
                    evidence: "Observed Blocker A in src/index.ts:1 during verification.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else if (reviewCallCount === 2) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: "Round 2 blocker B",
                checked_criteria: ["Check B"],
                findings: [
                  {
                    severity: "blocker",
                    category: "edge_case",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: "Blocker B",
                    description: "Fix B",
                    evidence: "Observed Blocker B in src/index.ts:1 during verification.",
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "approve",
                summary: "Approved on Round 3",
                checked_criteria: ["Check A", "Check B"],
                findings: [],
              }),
            });
          }
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 3,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Implement core parser",
      summary: "Parser with edge-case guards",
      prompt: "Implement core parser in src/index.ts",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "approved") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(workerTurnCount).toBe(3);
    expect(reviewCallCount).toBe(3);

    // Turn 2 fix prompt receives Turn 1's FULL report (beyond 420-char excerpt) + rewrite instructions
    expect(seenWorkerPrompts[1]).toContain(r1TailMarker);
    expect(seenWorkerPrompts[1]).toContain("<previous_final_report>");
    expect(seenWorkerPrompts[1]).toContain("最終レポートの出力要件（必須）");
    expect(seenWorkerPrompts[1]).toContain("Implement core parser");

    // Turn 3 fix prompt receives Turn 2's UPDATED rewritten report (NOT stale Turn 1!)
    expect(seenWorkerPrompts[2]).toContain("R2_UPDATED_MARKER");
    expect(seenWorkerPrompts[2]).not.toContain(r1TailMarker);
    expect(seenWorkerPrompts[2]).toContain("最終レポートの出力要件（必須）");

    // Final completed task holds Turn 3's latest rewritten report (never pinned to stale Turn 1)
    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(finalTask.finalReport).toBe(r3Report);
    expect(finalTask.finalReport).toContain("R3_FINAL_MARKER");
    expect(finalTask.finalReport).not.toContain(r1TailMarker);

    await controller.shutdown();
  });

  it("passes previous final report and rewrite instructions on deterministic gate auto-fix and manual applyReviewFixes", async () => {
    const dataDir = makeTempDir("conductor-rev-gate-and-manual-fix-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const seenWorkerPrompts: string[] = [];
    let workerTurnCount = 0;
    let verifyCallCount = 0;
    let reviewCallCount = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          seenWorkerPrompts.push(opts.prompt);
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount * 10};\n`,
            "utf8",
          );
          const reportText =
            workerTurnCount === 1
              ? "初回レポート: src/index.ts を実装（GATE_R1_REPORT_MARKER）"
              : workerTurnCount === 2
                ? "ゲート修正後レポート: typecheck エラーを修正し全体最新化（GATE_R2_REPORT_MARKER）"
                : "手動修正後レポート: 指摘 F-r2-01 を解消し最新状態へ統合（MANUAL_R3_REPORT_MARKER）";
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-gate-manual");
            callbacks.onComplete?.({ ok: true, finalText: reportText });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      verifyCommandRunner: async ({ command }) => {
        verifyCallCount += 1;
        if (verifyCallCount === 1) {
          return {
            command,
            exitCode: 2,
            durationMs: 20,
            passed: false,
            outputTail: "error TS2322: Type string is not assignable to number",
          };
        }
        return {
          command,
          exitCode: 0,
          durationMs: 10,
          passed: true,
          outputTail: "ok",
        };
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCallCount += 1;
        queueMicrotask(() => {
          // After gate passes on Round 2, return a blocker when maxFixIterations (1) is already exhausted
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker after gate pass",
              checked_criteria: ["Check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Edge case after gate fix",
                  description: "Handle zero input",
                  evidence: "Verified failure for input 0 at src/index.ts:1.",
                  verification_method: "repro_execution",
                  verified_by_execution: true,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 1,
      verifyCommands: ["pnpm typecheck"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Gate & manual fix task",
      summary: "Verify gate fix and manual applyReviewFixes report carryover",
      prompt: "Update src/index.ts safely",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for: Turn 1 -> Gate fail -> Turn 2 (gate auto-fix) -> Gate pass -> Review R2 blocker -> escalated (maxFixIterations=1)
    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && t.reviewSummary?.status === "escalated") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(workerTurnCount).toBe(2);
    expect(verifyCallCount).toBe(2);
    expect(reviewCallCount).toBe(1);

    // Deterministic gate auto-fix prompt (Turn 2) received Turn 1's report + rewrite instructions
    expect(seenWorkerPrompts[1]).toContain("pnpm typecheck");
    expect(seenWorkerPrompts[1]).toContain("GATE_R1_REPORT_MARKER");
    expect(seenWorkerPrompts[1]).toContain("検証ゲート失敗への対応の要点");

    // Disable auto-review so manual applyReviewFixes completes cleanly after Turn 3
    controller.setCodeReviewConfig({ autoReviewOnComplete: false });
    const manualFixRes = await controller.applyReviewFixes(taskId, {
      extraInstruction: "ゼロ入力テストも追加してください",
    });
    expect(manualFixRes.ok).toBe(true);

    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && workerTurnCount === 3) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(workerTurnCount).toBe(3);
    // Manual applyReviewFixes prompt (Turn 3) received Turn 2's updated report (NOT stale Turn 1!) + rewrite instructions
    expect(seenWorkerPrompts[2]).toContain("GATE_R2_REPORT_MARKER");
    expect(seenWorkerPrompts[2]).not.toContain("GATE_R1_REPORT_MARKER");
    expect(seenWorkerPrompts[2]).toContain("ゼロ入力テストも追加してください");
    expect(seenWorkerPrompts[2]).toContain("最終レポートの出力要件（必須）");

    const completedTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(completedTask.finalReport).toContain("MANUAL_R3_REPORT_MARKER");

    await controller.shutdown();
  });

  it("ignores partial output from failed or interrupted fix turns and reuses the last succeeded report (or falls back to workerPrompt) on manual applyReviewFixes", async () => {
    const dataDir = makeTempDir("conductor-rev-failed-fix-retry-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    const seenWorkerPrompts: string[] = [];
    let workerTurnCount = 0;

    const r1SucceededReport =
      "## 初回完了レポート\n空文字処理を除くパーサー本体を実装しました（SUCCEEDED_R1_REPORT_MARKER）。";
    const r2FailedPartial = "PARTIAL_OUTPUT: I am still investigating empty input.";
    const r3InterruptedPartial = "PARTIAL_INTERRUPTED: Halfway through editing parser.";
    const r4FinalRewrittenReport =
      "## 最終完了レポート\n空文字処理を含め全指摘を解消しました（FINAL_R4_REPORT_MARKER）。";

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerTurnCount += 1;
          seenWorkerPrompts.push(opts.prompt);
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerTurnCount + 1};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-failed-retry");
            if (workerTurnCount === 1) {
              callbacks.onComplete?.({ ok: true, finalText: r1SucceededReport });
            } else if (workerTurnCount === 2) {
              // Auto-fix turn emits partial output and then FAILS
              callbacks.onTextDelta?.(r2FailedPartial);
              callbacks.onComplete?.({
                ok: false,
                finalText: r2FailedPartial,
                errorMessage: "CLI exited unexpectedly",
              });
            } else if (workerTurnCount === 3) {
              // First manual retry emits partial output and gets INTERRUPTED
              callbacks.onTextDelta?.(r3InterruptedPartial);
              callbacks.onComplete?.({
                ok: false,
                interrupted: true,
                finalText: r3InterruptedPartial,
              });
            } else {
              callbacks.onComplete?.({ ok: true, finalText: r4FinalRewrittenReport });
            }
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker found on empty input",
              checked_criteria: ["Empty input"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Empty input crashes",
                  description: "Handle empty input safely",
                  evidence: "Reproduced crash on empty input at src/index.ts:1.",
                  verification_method: "repro_execution",
                  verified_by_execution: true,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });

    controller.registerProject(repo, "demo");
    controller.setAutoLandOnComplete(false);
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 2,
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Safe parser",
      summary: "Parse inputs safely",
      prompt: "Implement safe parser in src/index.ts",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    // Wait for Turn 1 -> Review R1 blocker -> Turn 2 auto-fix FAIL with partial output
    for (let i = 0; i < 120; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "failed" && workerTurnCount === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(workerTurnCount).toBe(2);
    const failedTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(failedTask.status).toBe("failed");
    expect(failedTask.finalReport).toBe(r2FailedPartial);

    // Disable auto-review so subsequent manual retries finish cleanly without extra review rounds
    controller.setCodeReviewConfig({ autoReviewOnComplete: false });

    // Retry 1 (after failed auto-fix): must receive R1 succeeded report, NOT r2FailedPartial!
    const retry1 = await controller.applyReviewFixes(taskId);
    expect(retry1.ok).toBe(true);
    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && workerTurnCount === 3) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(workerTurnCount).toBe(3);
    expect(seenWorkerPrompts[2]).toContain("SUCCEEDED_R1_REPORT_MARKER");
    expect(seenWorkerPrompts[2]).not.toContain(r2FailedPartial);

    // Retry 2 (after interrupted manual fix with partial text): must STILL receive R1 succeeded report, NOT r3InterruptedPartial!
    const retry2 = await controller.applyReviewFixes(taskId);
    expect(retry2.ok).toBe(true);
    for (let i = 0; i < 80; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.status === "needs_review" && workerTurnCount === 4) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(workerTurnCount).toBe(4);
    expect(seenWorkerPrompts[3]).toContain("SUCCEEDED_R1_REPORT_MARKER");
    expect(seenWorkerPrompts[3]).not.toContain(r3InterruptedPartial);

    const doneTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(doneTask.finalReport).toBe(r4FinalRewrittenReport);

    // Also verify case with NO prior succeeded report: Turn 1 fails with partial text -> manual review -> applyReviewFixes falls back to workerPrompt!
    let task2TurnCount = 0;
    const task2Prompts: string[] = [];
    const dataDir2 = makeTempDir("conductor-rev-no-prior-success-");
    const repo2 = initGitRepo();
    const store2 = new StateStore(dataDir2);
    const controller2 = new ConductorController({
      store: store2,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          task2TurnCount += 1;
          task2Prompts.push(opts.prompt);
          fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), `export const v = ${task2TurnCount + 1};\n`, "utf8");
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-sess-no-prior-success");
            if (task2TurnCount === 1) {
              callbacks.onTextDelta?.("PARTIAL_FIRST_TURN_FAILURE");
              callbacks.onComplete?.({
                ok: false,
                finalText: "PARTIAL_FIRST_TURN_FAILURE",
                errorMessage: "crashed on turn 1",
              });
            } else {
              callbacks.onComplete?.({ ok: true, finalText: "Recovered complete report" });
            }
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        queueMicrotask(() => {
          cb.onComplete({
            ok: true,
            finalText: JSON.stringify({
              verdict: "request_changes",
              summary: "Blocker on failed first turn",
              checked_criteria: ["Check"],
              findings: [
                {
                  severity: "blocker",
                  category: "bug",
                  confidence: "high",
                  file: "src/index.ts",
                  start_line: 1,
                  end_line: 1,
                  title: "Broken code",
                  description: "Fix broken code",
                  evidence: "Observed broken code in src/index.ts:1.",
                  verification_method: "static_analysis",
                  verified_by_execution: false,
                },
              ],
            }),
          });
        });
        return { cancel: () => {} };
      },
    });
    controller2.registerProject(repo2, "demo");
    controller2.setAutoLandOnComplete(false);
    controller2.setCodeReviewConfig({ enabled: true, autoReviewOnComplete: false });
    controller2.setWorkerProvider("claude");

    const mcpHandler2 = (
      controller2 as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller2);
    const startRes2 = await mcpHandler2("start_worker", {
      project_name: "demo",
      title: "First turn fail fallback",
      summary: "Fallback check",
      prompt: "ORIGINAL_WORKER_PROMPT_FALLBACK_MARKER",
      provider: "claude",
    });
    const taskId2 = (JSON.parse(startRes2.text) as { task: { id: string } }).task.id;

    for (let i = 0; i < 80; i += 1) {
      const t = controller2.getSnapshot().tasks.find((x) => x.id === taskId2);
      if (t && t.status === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const rev2 = await controller2.runTaskReview(taskId2, { trigger: "manual_ui" });
    expect(rev2.ok).toBe(true);
    for (let i = 0; i < 80; i += 1) {
      const t = controller2.getSnapshot().tasks.find((x) => x.id === taskId2);
      if (t?.reviewSummary?.status === "changes_requested") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const apply2 = await controller2.applyReviewFixes(taskId2);
    expect(apply2.ok).toBe(true);
    for (let i = 0; i < 80; i += 1) {
      const t = controller2.getSnapshot().tasks.find((x) => x.id === taskId2);
      if (t && t.status === "needs_review" && task2TurnCount === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // Must NOT treat partial failed Turn 1 output as previous report; must fall back to original workerPrompt
    expect(task2Prompts[1]).not.toContain("PARTIAL_FIRST_TURN_FAILURE");
    expect(task2Prompts[1]).not.toContain("<previous_final_report>");
    expect(task2Prompts[1]).toContain("ORIGINAL_WORKER_PROMPT_FALLBACK_MARKER");

    await controller.shutdown();
    await controller2.shutdown();
  });

  it("persists report provenance across app restart and re-review for manual fix, review finding auto-fix, and deterministic gate auto-fix (F-r2-01)", async () => {
    // Helper that creates a repo, runs Turn 1 to failure with partial output (or Turn 1 success -> Turn 2 failure),
    // shuts down the controller, and restarts a fresh StateStore + ConductorController.
    const blockerFindingJson = JSON.stringify({
      verdict: "request_changes",
      summary: "Blocker detected after restart",
      checked_criteria: ["Check"],
      findings: [
        {
          severity: "blocker",
          category: "bug",
          confidence: "high",
          file: "src/index.ts",
          start_line: 1,
          end_line: 1,
          title: "Restart blocker",
          description: "Fix restart blocker",
          evidence: "Verified defect in src/index.ts:1 after restart.",
          verification_method: "repro_execution",
          verified_by_execution: true,
        },
      ],
    });
    const approveJson = JSON.stringify({
      verdict: "approve",
      summary: "Approved after fix",
      checked_criteria: ["Check"],
      findings: [],
    });

    // --- Part 1: Failed Turn 1 (no prior succeeded report) -> Restart -> Re-review across all 3 paths ---
    for (const mode of ["manual_apply", "review_auto_fix", "gate_auto_fix"] as const) {
      const dataDir = makeTempDir(`conductor-rev-f-r2-01-fail-${mode}-`);
      const repo = initGitRepo();
      const partialFail = `PARTIAL_FAIL_${mode.toUpperCase()}`;
      const originalPrompt = `ORIGINAL_WORKER_PROMPT_${mode.toUpperCase()}`;

      // Session 1: Turn 1 writes a diff, emits partial output, and FAILS
      const c1 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 2;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-${mode}`);
              callbacks.onTextDelta?.(partialFail);
              callbacks.onComplete?.({
                ok: false,
                finalText: partialFail,
                errorMessage: "failed mid-turn",
              });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
      });
      c1.registerProject(repo, "demo");
      c1.setAutoLandOnComplete(false);
      c1.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: false,
        autoFixBlockers: true,
        maxFixIterations: 1,
        verifyCommands: mode === "gate_auto_fix" ? ["pnpm typecheck"] : [],
      });
      c1.setWorkerProvider("claude");

      const mcp1 = (
        c1 as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(c1);
      const startRes = await mcp1("start_worker", {
        project_name: "demo",
        title: `Restart fail ${mode}`,
        summary: `Summary ${mode}`,
        prompt: originalPrompt,
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const failedBeforeRestart = c1.getSnapshot().tasks.find((x) => x.id === taskId)!;
      expect(failedBeforeRestart.status).toBe("failed");
      expect(failedBeforeRestart.finalReport).toBe(partialFail);
      expect(failedBeforeRestart.lastSucceededFinalReport).toBeNull();
      await c1.shutdown();

      // Session 2 (App Restart): fresh StateStore + ConductorController
      const restartedPrompts: string[] = [];
      let verifyCount = 0;
      let reviewCount = 0;
      const c2 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            restartedPrompts.push(opts.prompt);
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 3;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-${mode}`);
              callbacks.onComplete?.({
                ok: true,
                finalText: `RECOVERED_COMPLETE_REPORT_${mode}`,
              });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        verifyCommandRunner: async ({ command }) => {
          verifyCount += 1;
          if (mode === "gate_auto_fix" && verifyCount === 1) {
            return {
              command,
              exitCode: 2,
              durationMs: 10,
              passed: false,
              outputTail: "error TS2322 after restart",
            };
          }
          return { command, exitCode: 0, durationMs: 5, passed: true, outputTail: "ok" };
        },
        reviewerExecutor: async (_req, cb) => {
          reviewCount += 1;
          queueMicrotask(() => {
            cb.onComplete({
              ok: true,
              finalText: reviewCount === 1 && mode !== "gate_auto_fix" ? blockerFindingJson : approveJson,
            });
          });
          return { cancel: () => {} };
        },
      });

      const runRes = await c2.runTaskReview(taskId, {
        trigger: mode === "gate_auto_fix" ? "auto_post_worker" : "manual_ui",
        autoFix: mode !== "manual_apply",
      });
      expect(runRes.ok).toBe(true);

      if (mode === "manual_apply") {
        // Wait for review to complete (status changes failed -> running -> needs_review)
        for (let i = 0; i < 80; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
          if (t?.status === "needs_review" && t.reviewSummary?.status === "changes_requested") break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const applyRes = await c2.applyReviewFixes(taskId);
        expect(applyRes.ok).toBe(true);
        for (let i = 0; i < 80; i += 1) {
          if (restartedPrompts.length >= 1) {
            const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
            if (t?.status === "needs_review") break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      } else {
        // Wait for auto-fix + round 2 approval
        for (let i = 0; i < 120; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
          if (t?.status === "needs_review" && t.reviewSummary?.status === "approved") break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }

      expect(restartedPrompts).toHaveLength(1);
      if (mode === "gate_auto_fix") {
        expect(verifyCount).toBe(2);
        expect(restartedPrompts[0]).toContain("pnpm typecheck");
      }
      expect(restartedPrompts[0]).not.toContain(partialFail);
      expect(restartedPrompts[0]).not.toContain("<previous_final_report>");
      expect(restartedPrompts[0]).toContain(originalPrompt);

      await c2.shutdown();
    }

    // --- Part 2: Turn 1 succeeded -> Turn 2 failed with partial output -> Restart -> Re-review across all 3 paths ---
    for (const mode of ["manual_apply", "review_auto_fix", "gate_auto_fix"] as const) {
      const dataDir = makeTempDir(`conductor-rev-f-r2-01-prev-ok-${mode}-`);
      const repo = initGitRepo();
      const succeededR1 = `SUCCEEDED_R1_REPORT_${mode.toUpperCase()}`;
      const partialR2 = `PARTIAL_R2_FAIL_${mode.toUpperCase()}`;

      let s1Turn = 0;
      const c1 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            s1Turn += 1;
            fs.writeFileSync(
              path.join(opts.cwd, "src", "index.ts"),
              `export const v = ${s1Turn + 1};\n`,
              "utf8",
            );
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-ok-${mode}`);
              if (s1Turn === 1) {
                callbacks.onComplete?.({ ok: true, finalText: succeededR1 });
              } else {
                callbacks.onTextDelta?.(partialR2);
                callbacks.onComplete?.({
                  ok: false,
                  finalText: partialR2,
                  errorMessage: "turn 2 crashed",
                });
              }
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
      });
      c1.registerProject(repo, "demo");
      c1.setAutoLandOnComplete(false);
      c1.setCodeReviewConfig({
        enabled: true,
        autoReviewOnComplete: false,
        autoFixBlockers: true,
        maxFixIterations: 1,
        verifyCommands: mode === "gate_auto_fix" ? ["pnpm typecheck"] : [],
      });
      c1.setWorkerProvider("claude");

      const mcp1 = (
        c1 as unknown as {
          handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(c1);
      const startRes = await mcp1("start_worker", {
        project_name: "demo",
        title: `Restart prev ok ${mode}`,
        summary: `Summary ${mode}`,
        prompt: `ORIGINAL_PROMPT_${mode}`,
        provider: "claude",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // Wait for Turn 1 success
      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "needs_review") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      // Send Turn 2 which fails with partial output
      const followUp = await c1.sendToTaskWorker(taskId, "Add extra validation");
      expect(followUp.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === taskId);
        if (t && t.status === "failed" && s1Turn === 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const beforeRestart = c1.getSnapshot().tasks.find((x) => x.id === taskId)!;
      expect(beforeRestart.finalReport).toBe(partialR2);
      expect(beforeRestart.lastSucceededFinalReport).toBe(succeededR1);
      await c1.shutdown();

      // Session 2 (App Restart)
      const restartedPrompts: string[] = [];
      let verifyCount = 0;
      let reviewCount = 0;
      const c2 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            restartedPrompts.push(opts.prompt);
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 99;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-ok-${mode}`);
              callbacks.onComplete?.({ ok: true, finalText: `REWRITTEN_${mode}` });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        verifyCommandRunner: async ({ command }) => {
          verifyCount += 1;
          if (mode === "gate_auto_fix" && verifyCount === 1) {
            return {
              command,
              exitCode: 1,
              durationMs: 10,
              passed: false,
              outputTail: "gate fail after restart",
            };
          }
          return { command, exitCode: 0, durationMs: 5, passed: true, outputTail: "ok" };
        },
        reviewerExecutor: async (_req, cb) => {
          reviewCount += 1;
          queueMicrotask(() => {
            cb.onComplete({
              ok: true,
              finalText: reviewCount === 1 && mode !== "gate_auto_fix" ? blockerFindingJson : approveJson,
            });
          });
          return { cancel: () => {} };
        },
      });

      const runRes = await c2.runTaskReview(taskId, {
        trigger: mode === "gate_auto_fix" ? "auto_post_worker" : "manual_ui",
        autoFix: mode !== "manual_apply",
      });
      expect(runRes.ok).toBe(true);

      if (mode === "manual_apply") {
        for (let i = 0; i < 80; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
          if (t?.status === "needs_review" && t.reviewSummary?.status === "changes_requested") break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const applyRes = await c2.applyReviewFixes(taskId);
        expect(applyRes.ok).toBe(true);
        for (let i = 0; i < 80; i += 1) {
          if (restartedPrompts.length >= 1) {
            const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
            if (t?.status === "needs_review") break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      } else {
        for (let i = 0; i < 120; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === taskId);
          if (t?.status === "needs_review" && t.reviewSummary?.status === "approved") break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }

      expect(restartedPrompts).toHaveLength(1);
      if (mode === "gate_auto_fix") {
        expect(verifyCount).toBe(2);
        expect(restartedPrompts[0]).toContain("pnpm typecheck");
      }
      expect(restartedPrompts[0]).toContain(succeededR1);
      expect(restartedPrompts[0]).toContain("<previous_final_report>");
      expect(restartedPrompts[0]).not.toContain(partialR2);

      await c2.shutdown();
    }

    // --- Part 3: Legacy persisted failed task (`lastSucceededFinalReport === undefined`) -> Restart -> Re-review ---
    {
      const dataDir = makeTempDir("conductor-rev-f-r2-01-legacy-");
      const repo = initGitRepo();
      fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 77;\n", "utf8");
      const seedStore = new StateStore(dataDir);
      const legacyTask: AgentTask = makeTask(repo, {
        id: "task-legacy-failed",
        status: "failed",
        provider: "claude",
        workerThreadId: "sess-legacy",
        workerPrompt: "LEGACY_ORIGINAL_WORKER_PROMPT",
        finalReport: "LEGACY_PARTIAL_FAILED_OUTPUT",
        latestOutput: "LEGACY_PARTIAL_FAILED_OUTPUT",
      });
      delete (legacyTask as { lastSucceededFinalReport?: string | null }).lastSucceededFinalReport;
      seedStore.save({
        ...seedStore.load(),
        projects: [
          {
            id: "proj-1",
            name: "demo",
            path: repo,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        tasks: [legacyTask],
        nextTaskNumber: 11,
        codeReviewConfig: {
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          autoReviewOnComplete: false,
          autoFixBlockers: true,
          maxFixIterations: 1,
        },
      });

      const legacyPrompts: string[] = [];
      let revCount = 0;
      const cLegacy = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            legacyPrompts.push(opts.prompt);
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 78;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.("sess-legacy");
              callbacks.onComplete?.({ ok: true, finalText: "LEGACY_FIXED_REPORT" });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        reviewerExecutor: async (_req, cb) => {
          revCount += 1;
          queueMicrotask(() => {
            cb.onComplete({ ok: true, finalText: revCount === 1 ? blockerFindingJson : approveJson });
          });
          return { cancel: () => {} };
        },
      });

      const runLegacy = await cLegacy.runTaskReview("task-legacy-failed", {
        trigger: "manual_ui",
        autoFix: true,
      });
      expect(runLegacy.ok).toBe(true);
      for (let i = 0; i < 120; i += 1) {
        const t = cLegacy.getSnapshot().tasks.find((x) => x.id === "task-legacy-failed");
        if (t?.status === "needs_review" && t.reviewSummary?.status === "approved") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(legacyPrompts).toHaveLength(1);
      expect(legacyPrompts[0]).not.toContain("LEGACY_PARTIAL_FAILED_OUTPUT");
      expect(legacyPrompts[0]).not.toContain("<previous_final_report>");
      expect(legacyPrompts[0]).toContain("LEGACY_ORIGINAL_WORKER_PROMPT");

      await cLegacy.shutdown();
    }
  });

  it("handles legacy failed/latestOutput-only tasks before turn mutation, preserves archived task fields on failed applyReviewFixes retry, and prevents CLI fallback prompt bypass/duplication (F-r3-01, F-r3-02, F-r3-03)", async () => {
    const blockerFindingJson = JSON.stringify({
      verdict: "request_changes",
      summary: "Blocker found",
      checked_criteria: ["Check"],
      findings: [
        {
          severity: "blocker",
          category: "bug",
          confidence: "high",
          file: "src/index.ts",
          start_line: 1,
          end_line: 1,
          title: "Round 3 blocker",
          description: "Fix blocker",
          evidence: "Observed concrete defect at src/index.ts:1.",
          verification_method: "repro_execution",
          verified_by_execution: true,
        },
      ],
    });
    const approveJson = JSON.stringify({
      verdict: "approve",
      summary: "Approved",
      checked_criteria: ["Check"],
      findings: [],
    });

    // --- F-r3-01 (1): Legacy failed task -> direct applyReviewFixes fails -> restart -> re-review across all 3 paths ---
    for (const mode of ["manual_apply", "review_auto_fix", "gate_auto_fix"] as const) {
      const dataDir = makeTempDir(`conductor-rev-f-r3-01-legacy-fail-${mode}-`);
      const repo = initGitRepo();
      fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 50;\n", "utf8");
      const legacyPartial = `LEGACY_FAILED_PARTIAL_${mode}`;
      const retryPartial = `RETRY_FAILED_PARTIAL_${mode}`;
      const origPrompt = `LEGACY_ORIG_PROMPT_${mode}`;

      const seedStore = new StateStore(dataDir);
      const legacyFailedTask: AgentTask = makeTask(repo, {
        id: "task-r3-legacy-fail",
        status: "failed",
        provider: "claude",
        workerThreadId: `sess-r3-fail-${mode}`,
        workerPrompt: origPrompt,
        finalReport: legacyPartial,
        latestOutput: legacyPartial,
        reviewRounds: [
          {
            round: 1,
            trigger: "manual_ui",
            status: "completed",
            executionMode: "verify_only",
            browserVerificationUsed: false,
            ephemeralWorktreeUsed: false,
            verdict: "request_changes",
            provider: "claude",
            model: "claude-opus-4-6",
            effort: "high",
            crossModel: true,
            baseCommit: null,
            reviewedCommit: null,
            summary: "Seed blocker",
            checkedCriteria: ["Check"],
            findings: [
              {
                id: "F-r1-01",
                severity: "blocker",
                category: "bug",
                confidence: "high",
                file: "src/index.ts",
                startLine: 1,
                endLine: 1,
                title: "Seed blocker",
                description: "Fix seed blocker",
                evidence: "Concrete seed blocker evidence at src/index.ts:1.",
                verificationMethod: "static_analysis",
                verifiedByExecution: false,
              },
            ],
            counts: {
              blocker: 1,
              warning: 0,
              nit: 0,
              dismissedBlocker: 0,
              verifiedByExecution: 0,
            },
            startedAt: "2026-12-21T00:00:00.000Z",
            finishedAt: "2026-12-21T00:00:01.000Z",
          },
        ],
      });
      delete (legacyFailedTask as { lastSucceededFinalReport?: string | null })
        .lastSucceededFinalReport;

      seedStore.save({
        ...seedStore.load(),
        projects: [
          {
            id: "proj-1",
            name: "demo",
            path: repo,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        tasks: [legacyFailedTask],
        nextTaskNumber: 12,
        codeReviewConfig: {
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          autoReviewOnComplete: false,
          autoFixBlockers: true,
          maxFixIterations: 1,
          verifyCommands: mode === "gate_auto_fix" ? ["pnpm typecheck"] : [],
        },
      });

      // Session 1: Manual applyReviewFixes directly on legacy failed task -> fails with partial output
      const c1 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (_opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-r3-fail-${mode}`);
              callbacks.onTextDelta?.(retryPartial);
              callbacks.onComplete?.({
                ok: false,
                finalText: retryPartial,
                errorMessage: "manual fix failed",
              });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
      });

      const firstApply = await c1.applyReviewFixes("task-r3-legacy-fail");
      expect(firstApply.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-legacy-fail");
        if (t?.status === "failed" && t.finalReport === retryPartial) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const afterFailedFix = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-legacy-fail")!;
      // Must remain null (NOT polluted with legacyPartial due to status="running" mutation order!)
      expect(afterFailedFix.lastSucceededFinalReport).toBeNull();
      await c1.shutdown();

      // Session 2 (Restart): Re-review across all 3 paths
      const restartedPrompts: string[] = [];
      let verifyCount = 0;
      let revCount = 0;
      const c2 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            restartedPrompts.push(opts.prompt);
            fs.writeFileSync(path.join(opts.cwd, "src", "index.ts"), "export const v = 51;\n", "utf8");
            queueMicrotask(() => {
              callbacks.onSessionId?.(`sess-r3-fail-${mode}`);
              callbacks.onComplete?.({ ok: true, finalText: `RECOVERED_${mode}` });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        verifyCommandRunner: async ({ command }) => {
          verifyCount += 1;
          if (mode === "gate_auto_fix" && verifyCount === 1) {
            return { command, exitCode: 2, durationMs: 5, passed: false, outputTail: "TS error" };
          }
          return { command, exitCode: 0, durationMs: 5, passed: true, outputTail: "ok" };
        },
        reviewerExecutor: async (_req, cb) => {
          revCount += 1;
          queueMicrotask(() => {
            cb.onComplete({
              ok: true,
              finalText: revCount === 1 && mode !== "gate_auto_fix" ? blockerFindingJson : approveJson,
            });
          });
          return { cancel: () => {} };
        },
      });

      const runRes = await c2.runTaskReview("task-r3-legacy-fail", {
        trigger: mode === "gate_auto_fix" ? "auto_post_worker" : "manual_ui",
        autoFix: mode !== "manual_apply",
      });
      expect(runRes.ok).toBe(true);

      if (mode === "manual_apply") {
        for (let i = 0; i < 80; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === "task-r3-legacy-fail");
          if (t?.status === "needs_review" && t.reviewSummary?.status === "changes_requested") break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const retryApply = await c2.applyReviewFixes("task-r3-legacy-fail");
        expect(retryApply.ok).toBe(true);
        for (let i = 0; i < 80; i += 1) {
          if (restartedPrompts.length >= 1) {
            const t = c2.getSnapshot().tasks.find((x) => x.id === "task-r3-legacy-fail");
            if (t?.status === "needs_review") break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      } else {
        for (let i = 0; i < 120; i += 1) {
          const t = c2.getSnapshot().tasks.find((x) => x.id === "task-r3-legacy-fail");
          if (t?.status === "needs_review" && t.reviewSummary?.status === "approved") break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }

      expect(restartedPrompts).toHaveLength(1);
      expect(restartedPrompts[0]).not.toContain(legacyPartial);
      expect(restartedPrompts[0]).not.toContain(retryPartial);
      expect(restartedPrompts[0]).not.toContain("<previous_final_report>");
      expect(restartedPrompts[0]).toContain(origPrompt);

      await c2.shutdown();
    }

    // --- F-r3-01 (2): Legacy succeeded task with ONLY latestOutput (finalReport === undefined) ---
    {
      const dataDir = makeTempDir("conductor-rev-f-r3-01-legacy-latest-only-");
      const repo = initGitRepo();
      fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 60;\n", "utf8");
      const seedStore = new StateStore(dataDir);
      const legacyLatestOnly: AgentTask = makeTask(repo, {
        id: "task-r3-latest-only",
        status: "needs_review",
        provider: "claude",
        workerThreadId: "sess-latest-only",
        workerPrompt: "Original legacy task",
        latestOutput: "LEGACY_LATEST_OUTPUT_SUCCEEDED_REPORT",
      });
      delete (legacyLatestOnly as { finalReport?: string | null }).finalReport;
      delete (legacyLatestOnly as { lastSucceededFinalReport?: string | null })
        .lastSucceededFinalReport;

      seedStore.save({
        ...seedStore.load(),
        projects: [
          {
            id: "proj-1",
            name: "demo",
            path: repo,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        tasks: [legacyLatestOnly],
        nextTaskNumber: 13,
        codeReviewConfig: {
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          autoReviewOnComplete: false,
          autoFixBlockers: true,
          maxFixIterations: 1,
        },
      });

      const seenPrompts: string[] = [];
      let turn = 0;
      const c1 = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            turn += 1;
            seenPrompts.push(opts.prompt);
            queueMicrotask(() => {
              callbacks.onSessionId?.("sess-latest-only");
              if (turn === 1) {
                callbacks.onTextDelta?.("FOLLOWUP_FAILED_PARTIAL");
                callbacks.onComplete?.({
                  ok: false,
                  finalText: "FOLLOWUP_FAILED_PARTIAL",
                  errorMessage: "failed",
                });
              } else {
                callbacks.onComplete?.({ ok: true, finalText: "RECOVERED_LATEST_ONLY" });
              }
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
        reviewerExecutor: async (_req, cb) => {
          queueMicrotask(() => cb.onComplete({ ok: true, finalText: blockerFindingJson }));
          return { cancel: () => {} };
        },
      });

      // Follow-up turn starts directly on legacy latestOutput-only task and fails
      const sendRes = await c1.sendToTaskWorker("task-r3-latest-only", "Try follow-up");
      expect(sendRes.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-latest-only");
        if (t?.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const afterFail = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-latest-only")!;
      // Must have preserved LEGACY_LATEST_OUTPUT_SUCCEEDED_REPORT BEFORE status="running" mutation
      expect(afterFail.lastSucceededFinalReport).toBe("LEGACY_LATEST_OUTPUT_SUCCEEDED_REPORT");

      const rev = await c1.runTaskReview("task-r3-latest-only", { trigger: "manual_ui", autoFix: false });
      expect(rev.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-latest-only");
        if (t?.status === "needs_review" && t.reviewSummary?.status === "changes_requested") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const apply = await c1.applyReviewFixes("task-r3-latest-only");
      expect(apply.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        if (seenPrompts.length >= 2) {
          const t = c1.getSnapshot().tasks.find((x) => x.id === "task-r3-latest-only");
          if (t?.status === "needs_review") break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(seenPrompts[1]).toContain("LEGACY_LATEST_OUTPUT_SUCCEEDED_REPORT");
      expect(seenPrompts[1]).not.toContain("FOLLOWUP_FAILED_PARTIAL");
      await c1.shutdown();
    }

    // --- F-r3-02: Archived completed task -> applyReviewFixes fails -> retry keeps archived succeeded report and never nests fix prompts ---
    {
      const dataDir = makeTempDir("conductor-rev-f-r3-02-archived-");
      const repo = initGitRepo();
      fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 70;\n", "utf8");
      const archivedSucceededReport = `ARCHIVED_SUCCEEDED_REPORT_MARKER\n${"完了報告詳細。".repeat(300)}`;
      const archivedWorkerPrompt = `ARCHIVED_ORIGINAL_WORKER_PROMPT_MARKER\n${"元依頼詳細。".repeat(200)}`;

      const seedStore = new StateStore(dataDir);
      const completedArchivedTask: AgentTask = makeTask(repo, {
        id: "task-r3-archived",
        status: "done",
        provider: "claude",
        workerThreadId: "sess-archived",
        workerPrompt: archivedWorkerPrompt,
        finalReport: archivedSucceededReport,
        lastSucceededFinalReport: archivedSucceededReport,
        latestOutput: archivedSucceededReport,
        reviewRounds: [
          {
            round: 1,
            trigger: "manual_ui",
            status: "completed",
            executionMode: "verify_only",
            browserVerificationUsed: false,
            ephemeralWorktreeUsed: false,
            verdict: "request_changes",
            provider: "claude",
            model: "claude-opus-4-6",
            effort: "high",
            crossModel: true,
            baseCommit: null,
            reviewedCommit: null,
            summary: "Archived blocker",
            checkedCriteria: ["Check"],
            findings: [
              {
                id: "F-r1-01",
                severity: "blocker",
                category: "bug",
                confidence: "high",
                file: "src/index.ts",
                startLine: 1,
                endLine: 1,
                title: "Archived blocker title",
                description: "Fix archived blocker",
                evidence: "Concrete evidence at src/index.ts:1.",
                verificationMethod: "static_analysis",
                verifiedByExecution: false,
              },
            ],
            counts: {
              blocker: 1,
              warning: 0,
              nit: 0,
              dismissedBlocker: 0,
              verifiedByExecution: 0,
            },
            startedAt: "2026-12-21T00:00:00.000Z",
            finishedAt: "2026-12-21T00:00:01.000Z",
          },
        ],
      });

      seedStore.save({
        ...seedStore.load(),
        projects: [
          {
            id: "proj-1",
            name: "demo",
            path: repo,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        tasks: [completedArchivedTask],
        nextTaskNumber: 14,
        codeReviewConfig: {
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          autoReviewOnComplete: false,
        },
      });

      // Confirm StateStore actually offloaded workerPrompt & lastSucceededFinalReport to archive
      const reloadedRaw = new StateStore(dataDir).load().tasks.find((t) => t.id === "task-r3-archived")!;
      expect(reloadedRaw.hasArchivedDetails).toBe(true);
      expect(reloadedRaw.workerPrompt).toBeUndefined();
      expect(reloadedRaw.lastSucceededFinalReport).toBeUndefined();

      const archivedPrompts: string[] = [];
      let archivedTurn = 0;
      const cArchived = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            archivedTurn += 1;
            archivedPrompts.push(opts.prompt);
            queueMicrotask(() => {
              callbacks.onSessionId?.("sess-archived");
              if (archivedTurn === 1) {
                callbacks.onTextDelta?.("ARCHIVED_FIX_FAILED_PARTIAL");
                callbacks.onComplete?.({
                  ok: false,
                  finalText: "ARCHIVED_FIX_FAILED_PARTIAL",
                  errorMessage: "archived fix crashed",
                });
              } else {
                callbacks.onComplete?.({ ok: true, finalText: "ARCHIVED_FIX_SUCCEEDED" });
              }
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
      });

      const firstArchivedFix = await cArchived.applyReviewFixes("task-r3-archived");
      expect(firstArchivedFix.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = cArchived.getSnapshot().tasks.find((x) => x.id === "task-r3-archived");
        if (t?.status === "failed" && archivedTurn === 1) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const midTask = cArchived.getSnapshot().tasks.find((x) => x.id === "task-r3-archived")!;
      // Original workerPrompt & succeeded report must have been hydrated onto the live task (not clobbered!)
      expect(midTask.workerPrompt).toBe(archivedWorkerPrompt);
      expect(midTask.lastSucceededFinalReport).toBe(archivedSucceededReport);

      const secondArchivedFix = await cArchived.applyReviewFixes("task-r3-archived");
      expect(secondArchivedFix.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = cArchived.getSnapshot().tasks.find((x) => x.id === "task-r3-archived");
        if (t?.status === "needs_review" && archivedTurn === 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(archivedPrompts).toHaveLength(2);
      expect(archivedPrompts[1]).toContain("ARCHIVED_SUCCEEDED_REPORT_MARKER");
      expect(archivedPrompts[1]).not.toContain("ARCHIVED_FIX_FAILED_PARTIAL");
      // Must NOT nest previous fix prompt inside the retry prompt
      const fixHeaderOccurrences = (
        archivedPrompts[1].match(/\[独立コードレビュー指摘の修正依頼/g) ?? []
      ).length;
      expect(fixHeaderOccurrences).toBe(1);

      await cArchived.shutdown();
    }

    // --- F-r3-03: CLI fresh session (no session & resume-failure fallback) respects redaction, char cap, and avoids duplicating workerPrompt ---
    for (const scenario of ["no_session", "resume_failure"] as const) {
      const dataDir = makeTempDir(`conductor-rev-f-r3-03-${scenario}-`);
      const repo = initGitRepo();
      fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const v = 80;\n", "utf8");
      const tailMarker = "UNBOUNDED_TAIL_MARKER_BEYOND_2000_CHARS";
      const secretToken = "super-secret-r3-03-token-xyz";
      const hugeSecretPrompt = `Authorization: Bearer ${secretToken}\n${"要件説明".repeat(700)}\n${tailMarker}`;

      const seedStore = new StateStore(dataDir);
      const taskNoReport: AgentTask = makeTask(repo, {
        id: "task-r3-fallback",
        status: "failed",
        provider: "claude",
        workerThreadId: scenario === "no_session" ? null : "stale-sess-id",
        workerPrompt: hugeSecretPrompt,
        finalReport: "PARTIAL_CRASH",
        lastSucceededFinalReport: null,
        latestOutput: "PARTIAL_CRASH",
        reviewRounds: [
          {
            round: 1,
            trigger: "manual_ui",
            status: "completed",
            executionMode: "verify_only",
            browserVerificationUsed: false,
            ephemeralWorktreeUsed: false,
            verdict: "request_changes",
            provider: "claude",
            model: "claude-opus-4-6",
            effort: "high",
            crossModel: true,
            baseCommit: null,
            reviewedCommit: null,
            summary: "Blocker",
            checkedCriteria: ["Check"],
            findings: [
              {
                id: "F-r1-01",
                severity: "blocker",
                category: "bug",
                confidence: "high",
                file: "src/index.ts",
                startLine: 1,
                endLine: 1,
                title: "Fallback blocker",
                description: "Fix fallback blocker",
                evidence: "Concrete evidence at src/index.ts:1.",
                verificationMethod: "static_analysis",
                verifiedByExecution: false,
              },
            ],
            counts: {
              blocker: 1,
              warning: 0,
              nit: 0,
              dismissedBlocker: 0,
              verifiedByExecution: 0,
            },
            startedAt: "2026-12-21T00:00:00.000Z",
            finishedAt: "2026-12-21T00:00:01.000Z",
          },
        ],
      });

      seedStore.save({
        ...seedStore.load(),
        projects: [
          {
            id: "proj-1",
            name: "demo",
            path: repo,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
        tasks: [taskNoReport],
        nextTaskNumber: 15,
        codeReviewConfig: {
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          autoReviewOnComplete: false,
        },
      });

      const receivedCalls: Array<{ prompt: string; sessionId?: string | null }> = [];
      const cFallback = new ConductorController({
        store: new StateStore(dataDir),
        browser: makeFakeBrowser(),
        onSnapshot: () => {},
        cliWorkerRunner: {
          runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
            receivedCalls.push({ prompt: opts.prompt, sessionId: opts.sessionId });
            queueMicrotask(() => {
              if (scenario === "resume_failure" && opts.sessionId) {
                // Fail resume with no output -> triggers automatic retry with fallbackPromptOnResumeFailure
                callbacks.onComplete?.({
                  ok: false,
                  finalText: "",
                  errorMessage: "session not found",
                });
                return;
              }
              callbacks.onSessionId?.("fresh-sess-id");
              callbacks.onComplete?.({ ok: true, finalText: "FRESH_SESSION_COMPLETE_REPORT" });
            });
            return { cancel: () => {}, waitForExit: () => Promise.resolve() };
          },
        },
      });

      const res = await cFallback.applyReviewFixes("task-r3-fallback");
      expect(res.ok).toBe(true);
      for (let i = 0; i < 80; i += 1) {
        const t = cFallback.getSnapshot().tasks.find((x) => x.id === "task-r3-fallback");
        if (t?.status === "needs_review") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const expectedCallCount = scenario === "resume_failure" ? 2 : 1;
      expect(receivedCalls).toHaveLength(expectedCallCount);
      const freshPrompt = receivedCalls[receivedCalls.length - 1]!.prompt;
      // Must NOT prepend raw [ORIGINAL TASK CONTEXT], must redact secret, must cap length, and must not duplicate prompt
      expect(freshPrompt).not.toContain("[ORIGINAL TASK CONTEXT]");
      expect(freshPrompt).not.toContain(secretToken);
      expect(freshPrompt).toContain("Bearer ••••••••");
      expect(freshPrompt).not.toContain(tailMarker);
      expect(freshPrompt).toContain("... [truncated]");
      const redactedHeaderCount = (freshPrompt.match(/Authorization: Bearer ••••••••/g) ?? [])
        .length;
      expect(redactedHeaderCount).toBe(1);

      await cFallback.shutdown();
    }
  });

  it("allows setting, persisting, and running more than 3 auto-fix iterations (e.g. 5 and 10 via MCP and controller)", async () => {
    const dataDir = makeTempDir("conductor-rev-uncapped-iters-");
    const repo = initGitRepo();
    const store = new StateStore(dataDir);

    let workerCalls = 0;
    let reviewCalls = 0;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      cliWorkerRunner: {
        runClaudeTurn: (opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          workerCalls += 1;
          fs.writeFileSync(
            path.join(opts.cwd, "src", "index.ts"),
            `export const v = ${workerCalls + 1};\n`,
            "utf8",
          );
          queueMicrotask(() => {
            callbacks.onSessionId?.("claude-uncapped-session");
            callbacks.onComplete?.({ ok: true, finalText: `Worker pass ${workerCalls}` });
          });
          return { cancel: () => {}, waitForExit: () => Promise.resolve() };
        },
      },
      reviewerExecutor: async (_req, cb) => {
        reviewCalls += 1;
        queueMicrotask(() => {
          // Approve only on round 6 (after 5 auto-fix iterations, beyond the old cap of 3)
          if (reviewCalls <= 5) {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "request_changes",
                summary: `Blocker at round ${reviewCalls}`,
                checked_criteria: ["Logic"],
                findings: [
                  {
                    severity: "blocker",
                    category: "bug",
                    confidence: "high",
                    file: "src/index.ts",
                    start_line: 1,
                    end_line: 1,
                    title: `Bug round ${reviewCalls}`,
                    description: "Still failing.",
                    evidence: `Reproduced failure on round ${reviewCalls} in src/index.ts:1.`,
                    verification_method: "repro_execution",
                    verified_by_execution: true,
                  },
                ],
              }),
            });
          } else {
            cb.onComplete({
              ok: true,
              finalText: JSON.stringify({
                verdict: "approve",
                summary: "Approved on round 6 after 5 auto-fix iterations",
                checked_criteria: ["Logic"],
                findings: [],
              }),
            });
          }
        });
        return { cancel: () => {} };
      },
      verifyCommandRunner: async ({ command }) => ({
        command,
        exitCode: 0,
        durationMs: 5,
        passed: true,
        outputTail: "ok",
      }),
    });

    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    // Update via MCP to 10, verify get_settings + StateStore persistence
    const updateTenRes = await mcpHandler("update_settings", {
      code_review: { max_fix_iterations: 10 },
    });
    expect(JSON.parse(updateTenRes.text).ok).toBe(true);
    const getTenRes = await mcpHandler("get_settings", { section: "code_review" });
    expect(JSON.parse(getTenRes.text).settings.code_review.max_fix_iterations).toBe(10);
    expect(new StateStore(dataDir).load().codeReviewConfig?.maxFixIterations).toBe(10);

    // Negative values normalize to 0 via MCP
    await mcpHandler("update_settings", {
      code_review: { max_fix_iterations: -4 },
    });
    expect(controller.getCodeReviewConfig().maxFixIterations).toBe(0);

    // Configure 5 auto-fix iterations and run a full worker -> review -> 5x fix -> approve cycle
    controller.registerProject(repo, "demo");
    controller.setCodeReviewConfig({
      enabled: true,
      autoReviewOnComplete: true,
      autoFixBlockers: true,
      maxFixIterations: 5,
      verifyCommands: ["echo ok"],
      landGatePolicy: "block_on_blocker",
    });
    controller.setWorkerProvider("claude");

    const startRes = await mcpHandler("start_worker", {
      project_name: "demo",
      title: "Five auto-fix iterations",
      prompt: "Implement feature",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    for (let i = 0; i < 200; i += 1) {
      const t = controller.getSnapshot().tasks.find((x) => x.id === taskId);
      if (t && t.reviewSummary?.status === "approved" && t.landStatus === "landed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(reviewCalls).toBe(6);
    expect(workerCalls).toBe(6); // 1 initial turn + 5 auto-fix turns
    expect(finalTask.reviewSummary?.status).toBe("approved");
    expect(finalTask.reviewSummary?.fixIterationsUsed).toBe(5);
    expect(finalTask.reviewSummary?.maxFixIterations).toBe(5);
    expect(finalTask.landStatus).toBe("landed");

    await controller.shutdown();
  });

  it("exposes code_review.inactivity_timeout_ms in update_settings MCP schema and reads/updates/persists it", async () => {
    const tools = settingsMCPTools();
    const updateTool = tools.find((t) => t.name === "update_settings");
    expect(updateTool).toBeDefined();
    const props = (updateTool!.inputSchema as { properties?: Record<string, unknown> }).properties;
    const codeReviewSchema = props?.code_review as
      | { properties?: Record<string, unknown> }
      | undefined;
    expect(codeReviewSchema?.properties?.inactivity_timeout_ms).toBeDefined();

    const dataDir = makeTempDir("conductor-rev-timeout-mcp-");
    const store = new StateStore(dataDir);
    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);

    // Default should be 600_000 ms (10 minutes)
    const initialGet = await mcpHandler("get_settings", { section: "code_review" });
    expect(JSON.parse(initialGet.text).settings.code_review.inactivity_timeout_ms).toBe(600_000);

    // Valid update via MCP persists to StateStore and reflects in get_settings
    const updateOk = await mcpHandler("update_settings", {
      code_review: { inactivity_timeout_ms: 900_000 },
    });
    expect(updateOk.isError).toBeFalsy();
    expect(JSON.parse(updateOk.text).ok).toBe(true);
    const afterUpdate = await mcpHandler("get_settings", { section: "code_review" });
    expect(JSON.parse(afterUpdate.text).settings.code_review.inactivity_timeout_ms).toBe(900_000);
    expect(new StateStore(dataDir).load().codeReviewConfig?.inactivityTimeoutMs).toBe(900_000);

    // Out-of-range numeric values clamp to 30_000..1_800_000 ms
    await mcpHandler("update_settings", { code_review: { inactivity_timeout_ms: 5_000 } });
    expect(controller.getCodeReviewConfig().inactivityTimeoutMs).toBe(30_000);
    await mcpHandler("update_settings", { code_review: { inactivity_timeout_ms: 9_999_999 } });
    expect(controller.getCodeReviewConfig().inactivityTimeoutMs).toBe(1_800_000);

    // Invalid types and unknown fields return validation errors without mutating saved state
    const badType = await mcpHandler("update_settings", {
      code_review: { inactivity_timeout_ms: "600000" },
    });
    expect(badType.isError).toBe(true);
    const unknownKey = await mcpHandler("update_settings", {
      code_review: { unknown_review_key: true },
    });
    expect(unknownKey.isError).toBe(true);
    expect(controller.getCodeReviewConfig().inactivityTimeoutMs).toBe(1_800_000);

    await controller.shutdown();
  });
});
