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
});
