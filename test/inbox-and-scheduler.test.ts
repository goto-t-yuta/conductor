import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildOrchestratorPromptWithMetaOp } from "../src/main/controller/prompt-helpers.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  type MCPToolResult,
} from "../src/main/local-mcp-server.js";
import { RemoteBridgeServer } from "../src/main/remote-server.js";
import { mergePersistedStates, StateStore } from "../src/main/state-store.js";
import {
  applyUpsertInboxItem,
  buildInboxItemChatAttachment,
  buildInboxItemQuoteMetadata,
  computeNextCronRun,
  filterInboxItems,
  isSafeInboxExternalUrl,
  sortInboxItems,
  upsertInboxItemAttachment,
  validateCronExpression,
} from "../src/shared/inbox.js";
import type { AgentTask, ChatAttachment, InboxItem, Project } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStubBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
  } as unknown as BrowserManager;
}

async function postJsonRpc(
  url: string,
  payload: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Generic Inbox domain model & Cron evaluator", () => {
  it("upserts idempotently by sourceKey and preserves done/dismissed/converted unless reopen is true", () => {
    const r1 = applyUpsertInboxItem(
      [],
      {
        sourceKey: "slack:C123:1733100000.000100",
        source: "Slack",
        title: "Review deployment checklist",
        summary: "Please review before 17:00",
        priority: "medium",
        sourceUrl: "https://example.slack.com/archives/C123/p1733100000000100",
      },
      { nowIso: "2026-12-02T01:00:00.000Z", generateId: () => "id-1" },
    );
    expect(r1.created).toBe(true);
    expect(r1.updated).toBe(false);
    expect(r1.item.status).toBe("open");

    // Mark as dismissed
    const dismissedList = r1.items.map((it) => ({ ...it, status: "dismissed" as const }));

    // Re-poll upsert should update metadata/priority WITHOUT silently reopening dismissed item
    const r2 = applyUpsertInboxItem(
      dismissedList,
      {
        sourceKey: "slack:C123:1733100000.000100",
        source: "Slack",
        title: "Review deployment checklist (updated)",
        priority: "high",
      },
      { nowIso: "2026-12-02T02:00:00.000Z" },
    );
    expect(r2.created).toBe(false);
    expect(r2.updated).toBe(true);
    expect(r2.items).toHaveLength(1);
    expect(r2.item.id).toBe("id-1");
    expect(r2.item.priority).toBe("high");
    expect(r2.item.status).toBe("dismissed");

    // Passing reopen: true explicitly reopens it
    const r3 = applyUpsertInboxItem(
      r2.items,
      {
        sourceKey: "slack:C123:1733100000.000100",
        source: "Slack",
        title: "Review deployment checklist (urgent follow-up)",
        reopen: true,
      },
      { nowIso: "2026-12-02T03:00:00.000Z" },
    );
    expect(r3.item.status).toBe("open");
  });

  it("sorts Inbox items by status -> priority (high/medium/low) -> earliest dueAt -> recency", () => {
    const base = {
      summary: "",
      createdAt: "2026-12-02T00:00:00.000Z",
      lastSeenAt: "2026-12-02T00:00:00.000Z",
    };
    const sorted = sortInboxItems([
      {
        ...base,
        id: "low-open",
        sourceKey: "k1",
        source: "Mail",
        title: "Low open",
        priority: "low",
        status: "open",
        updatedAt: "2026-12-02T05:00:00.000Z",
      },
      {
        ...base,
        id: "high-done",
        sourceKey: "k2",
        source: "Teams",
        title: "High done",
        priority: "high",
        status: "done",
        updatedAt: "2026-12-02T06:00:00.000Z",
      },
      {
        ...base,
        id: "high-later-due",
        sourceKey: "k3",
        source: "Slack",
        title: "High later due",
        priority: "high",
        status: "open",
        dueAt: "2026-12-05T10:00:00.000Z",
        updatedAt: "2026-12-02T04:00:00.000Z",
      },
      {
        ...base,
        id: "high-earlier-due",
        sourceKey: "k4",
        source: "Outlook",
        title: "High earlier due",
        priority: "high",
        status: "open",
        dueAt: "2026-12-03T09:00:00.000Z",
        updatedAt: "2026-12-02T01:00:00.000Z",
      },
      {
        ...base,
        id: "med-open",
        sourceKey: "k5",
        source: "GitHub",
        title: "Medium open",
        priority: "medium",
        status: "open",
        updatedAt: "2026-12-02T03:00:00.000Z",
      },
    ]);

    expect(sorted.map((i) => i.id)).toEqual([
      "high-earlier-due",
      "high-later-due",
      "med-open",
      "low-open",
      "high-done",
    ]);

    const onlySlack = filterInboxItems(sorted, { source: "slack", status: "open" });
    expect(onlySlack.map((i) => i.id)).toEqual(["high-later-due"]);
  });

  it("validates external URLs safely and rejects unsafe protocols", () => {
    expect(isSafeInboxExternalUrl("https://teams.microsoft.com/l/message/123")).toBe(true);
    expect(isSafeInboxExternalUrl("slack://channel?team=T1&id=C1")).toBe(true);
    expect(isSafeInboxExternalUrl("msteams:/l/chat/0/0")).toBe(true);
    expect(isSafeInboxExternalUrl("mailto:user@example.com")).toBe(true);
    expect(isSafeInboxExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeInboxExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeInboxExternalUrl("data:text/html,<h1>x</h1>")).toBe(false);
  });

  it("validates and computes next run times for 5-field cron expressions", () => {
    expect(validateCronExpression("*/30 9-19 * * 1-5").ok).toBe(true);
    expect(validateCronExpression("0 9 * * 1,3,5").ok).toBe(true);
    expect(validateCronExpression("0 0 1 1 *").ok).toBe(true);
    expect(validateCronExpression("invalid cron").ok).toBe(false);
    expect(validateCronExpression("60 * * * *").ok).toBe(false);
    expect(validateCronExpression("*/0 * * * *").ok).toBe(false);

    // Local Wednesday 2026-12-02 09:10 -> next */30 9-19 * * 1-5 should be 09:30 same day
    const from = new Date(2026, 11, 2, 9, 10, 0, 0);
    const next = computeNextCronRun("*/30 9-19 * * 1-5", from);
    expect(next).not.toBeNull();
    expect(next!.getFullYear()).toBe(2026);
    expect(next!.getMonth()).toBe(11);
    expect(next!.getDate()).toBe(2);
    expect(next!.getHours()).toBe(9);
    expect(next!.getMinutes()).toBe(30);

    // Local Friday 2026-12-04 19:45 -> skips weekend to Monday 2026-12-07 09:00
    const fridayLate = new Date(2026, 11, 4, 19, 45, 0, 0);
    const mondayMorning = computeNextCronRun("*/30 9-19 * * 1-5", fridayLate);
    expect(mondayMorning).not.toBeNull();
    expect(mondayMorning!.getDay()).toBe(1);
    expect(mondayMorning!.getDate()).toBe(7);
    expect(mondayMorning!.getHours()).toBe(9);
    expect(mondayMorning!.getMinutes()).toBe(0);
  });
});

describe("StateStore persistence, MCP server, ScheduledJobScheduler, and Task conversion", () => {
  it("persists and merges inboxItems and scheduledJobs across StateStore instances", () => {
    const dataDir = makeTempDir("conductor-inbox-store-");
    const storeA = new StateStore(dataDir, { writerId: "writer-a" });
    const storeB = new StateStore(dataDir, { writerId: "writer-b" });

    const stateA = storeA.load();
    stateA.inboxItems = [
      {
        id: "inb-1",
        sourceKey: "teams:msg-1",
        source: "Teams",
        title: "Approve Q4 budget",
        summary: "Needs sign-off by Friday",
        priority: "high",
        status: "open",
        createdAt: "2026-12-02T01:00:00.000Z",
        updatedAt: "2026-12-02T01:00:00.000Z",
        lastSeenAt: "2026-12-02T01:00:00.000Z",
      },
    ];
    stateA.scheduledJobs = [
      {
        id: "job-1",
        name: "Morning Triage",
        description: null,
        enabled: true,
        scheduleKind: "interval",
        intervalMinutes: 30,
        cronExpression: "*/30 9-19 * * 1-5",
        prompt: "Check messages and upsert",
        projectId: null,
        provider: null,
        model: null,
        lastRunAt: null,
        nextRunAt: "2026-12-02T01:30:00.000Z",
        lastStatus: "idle",
        lastError: null,
        lastOutputSummary: null,
        lastItemsUpserted: 0,
        runCount: 0,
        createdAt: "2026-12-02T01:00:00.000Z",
        updatedAt: "2026-12-02T01:00:00.000Z",
      },
    ];
    expect(storeA.save(stateA).ok).toBe(true);

    const loaded = storeB.load();
    expect(loaded.inboxItems).toHaveLength(1);
    expect(loaded.inboxItems?.[0]?.sourceKey).toBe("teams:msg-1");
    expect(loaded.scheduledJobs).toHaveLength(1);
    expect(loaded.scheduledJobs?.[0]?.name).toBe("Morning Triage");

    const merged = mergePersistedStates(
      loaded,
      {
        ...loaded,
        inboxItems: [
          {
            ...loaded.inboxItems![0]!,
            status: "done",
            updatedAt: "2026-12-02T02:00:00.000Z",
          },
          {
            id: "inb-2",
            sourceKey: "outlook:mail-2",
            source: "Outlook",
            title: "Invoice confirmation",
            summary: "Verify vendor invoice",
            priority: "medium",
            status: "open",
            createdAt: "2026-12-02T02:00:00.000Z",
            updatedAt: "2026-12-02T02:00:00.000Z",
            lastSeenAt: "2026-12-02T02:00:00.000Z",
          },
        ],
      },
      { preferDiskScalars: true },
    );
    expect(merged.inboxItems).toHaveLength(2);
    expect(merged.inboxItems?.find((i) => i.sourceKey === "teams:msg-1")?.status).toBe("done");
    expect(merged.inboxItems?.find((i) => i.sourceKey === "outlook:mail-2")?.source).toBe(
      "Outlook",
    );
  });

  it("handles Inbox MCP tools end-to-end over LocalMCPServer HTTP JSON-RPC with jobId attribution", async () => {
    const dataDir = makeTempDir("conductor-inbox-mcp-");
    const store = new StateStore(dataDir);
    let nowMs = Date.parse("2026-12-02T00:00:00.000Z");

    let finishJobRun: (() => void) | null = null;
    const controller = new ConductorController({
      store,
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      now: () => nowMs,
      scheduledJobExecutor: () => ({
        cancel: () => {},
        promise: new Promise((resolve) => {
          finishJobRun = () => resolve({ ok: true, outputSummary: "Upserted 1 urgent item." });
        }),
      }),
    });

    const jobRes = controller.upsertScheduledJob({
      name: "External Message Poll",
      scheduleKind: "interval",
      intervalMinutes: 15,
      prompt: "Poll messages via local skills",
      enabled: true,
    });
    expect(jobRes.ok).toBe(true);
    const jobId = jobRes.job!.id;

    // Trigger manual run so job is actively running
    const runRes = controller.runScheduledJobNow(jobId);
    expect(runRes.ok).toBe(true);
    expect(runRes.started).toBe(true);
    expect(controller.listScheduledJobs()[0]?.lastStatus).toBe("running");

    // Overlapping run must be rejected cleanly
    const dupRun = controller.runScheduledJobNow(jobId);
    expect(dupRun.ok).toBe(false);

    // Expose controller's MCP handler via real LocalMCPServer
    const callControllerMcp = (
      controller as unknown as {
        handleMCPToolCall: (
          n: string,
          a: Record<string, unknown>,
          c?: { jobId?: string },
        ) => Promise<MCPToolResult>;
      }
    ).handleMCPToolCall.bind(controller);

    const mcpServer = new LocalMCPServer(conductorMCPTools(), (name, args, ctx) =>
      callControllerMcp(name, args, ctx),
    );
    const baseUrl = await mcpServer.start();
    try {
      const scopedUrl = `${baseUrl}?jobId=${encodeURIComponent(jobId)}`;
      const authHeader = { Authorization: `Bearer ${mcpServer.bearerToken}` };

      // 1. tools/list contains generic Inbox & Scheduled Job tools
      const listTools = await postJsonRpc(
        scopedUrl,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        authHeader,
      );
      expect(listTools.status).toBe(200);
      const toolNames = (
        listTools.body.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name);
      expect(toolNames).toContain("upsert_inbox_item");
      expect(toolNames).toContain("list_inbox_items");
      expect(toolNames).toContain("update_inbox_item");
      expect(toolNames).toContain("delete_inbox_item");
      expect(toolNames).toContain("list_scheduled_jobs");
      expect(toolNames).toContain("run_scheduled_job");

      // 2. upsert_inbox_item with jobId query param automatically attributes scheduledJobId & increments count
      const upsertRes = await postJsonRpc(
        scopedUrl,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "upsert_inbox_item",
            arguments: {
              source_key: "teams:thread-42",
              source: "Teams",
              title: "Confirm production rollout window",
              summary: "Ops asked whether 21:00 JST works.",
              priority: "high",
              sender: "Tanaka",
              channel: "#release-ops",
              source_url: "https://teams.microsoft.com/l/message/42",
              suggested_prompt: "Draft a concise reply confirming 21:00 JST.",
            },
          },
        },
        authHeader,
      );
      const upsertText = (
        upsertRes.body.result as { content: Array<{ text: string }> }
      ).content[0]!.text;
      const upsertParsed = JSON.parse(upsertText) as {
        ok: boolean;
        created: boolean;
        item: { id: string; scheduledJobId: string };
      };
      expect(upsertParsed.ok).toBe(true);
      expect(upsertParsed.created).toBe(true);
      expect(upsertParsed.item.scheduledJobId).toBe(jobId);

      // Finish the running job and check recorded metrics & nextRunAt
      nowMs += 60_000;
      finishJobRun!();
      await new Promise((r) => setTimeout(r, 20));

      const finishedJob = controller.listScheduledJobs().find((j) => j.id === jobId)!;
      expect(finishedJob.lastStatus).toBe("success");
      expect(finishedJob.lastItemsUpserted).toBe(1);
      expect(finishedJob.runCount).toBe(1);
      expect(finishedJob.lastOutputSummary).toContain("Upserted 1 urgent item.");
      expect(finishedJob.nextRunAt).toBe(new Date(nowMs + 15 * 60_000).toISOString());

      // 3. list_inbox_items returns the item
      const listItemsRes = await postJsonRpc(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "list_inbox_items", arguments: { status: "open" } },
        },
        authHeader,
      );
      const listParsed = JSON.parse(
        (listItemsRes.body.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; matched: number; items: Array<{ sourceKey: string }> };
      expect(listParsed.ok).toBe(true);
      expect(listParsed.matched).toBe(1);
      expect(listParsed.items[0]?.sourceKey).toBe("teams:thread-42");

      // 4. update_inbox_item accepts source_key directly
      const updateRes = await postJsonRpc(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "update_inbox_item",
            arguments: { item_id: "teams:thread-42", status: "done" },
          },
        },
        authHeader,
      );
      const updateParsed = JSON.parse(
        (updateRes.body.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; item: { status: string } };
      expect(updateParsed.ok).toBe(true);
      expect(updateParsed.item.status).toBe("done");
    } finally {
      await mcpServer.stop();
      await controller.shutdown();
    }
  });

  it("auto-triggers due scheduled jobs on tick, records errors, and converts Inbox item to an active Worker task", async () => {
    const dataDir = makeTempDir("conductor-inbox-convert-");
    const projectDir = makeTempDir("conductor-inbox-proj-");
    const store = new StateStore(dataDir);
    let nowMs = Date.parse("2026-12-02T00:00:00.000Z");

    const launchedWorkerPrompts: string[] = [];
    const launchedWorkerCwds: string[] = [];
    const jobExecutions: string[] = [];

    const controller = new ConductorController({
      store,
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      now: () => nowMs,
      scheduledJobExecutor: (job) => {
        jobExecutions.push(job.id);
        return {
          cancel: () => {},
          promise: Promise.resolve({
            ok: false,
            errorMessage: "Local CLI session expired; please sign in.",
          }),
        };
      },
      cliWorkerRunner: {
        runAgyTurn: (opts, _cb: CliTurnCallbacks): RunningCliTurn => {
          launchedWorkerPrompts.push(opts.prompt);
          launchedWorkerCwds.push(opts.cwd);
          return {
            cancel: () => {},
          };
        },
      },
    });

    // Configure AGY as available worker provider
    (
      controller as unknown as {
        workerProvider: string;
        providers: Record<string, unknown>;
      }
    ).workerProvider = "agy";
    (
      controller as unknown as {
        providers: Record<string, unknown>;
      }
    ).providers = {
      codex: { id: "codex", label: "Codex", available: false, detail: "", models: [] },
      agy: {
        id: "agy",
        label: "AGY",
        available: true,
        detail: "ok",
        models: [
          {
            id: "gemini-4-neon-high",
            model: "gemini-4-neon-high",
            displayName: "Gemini 4 Neon",
            description: "",
            supportedEfforts: [],
            defaultEffort: "",
            isDefault: true,
          },
        ],
      },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    };

    const project = controller.registerProject(projectDir, "billing-api")!;
    const job = controller.upsertScheduledJob({
      name: "Erroring Job",
      scheduleKind: "interval",
      intervalMinutes: 10,
      prompt: "Check inbox",
      enabled: true,
    }).job!;

    // Not due yet
    expect(controller.tickScheduledJobs()).toEqual([]);

    // Advance 10 minutes -> tick triggers job and records error cleanly
    nowMs += 10 * 60_000;
    expect(controller.tickScheduledJobs()).toEqual([job.id]);
    await new Promise((r) => setTimeout(r, 20));
    expect(jobExecutions).toEqual([job.id]);
    const erroredJob = controller.listScheduledJobs().find((j) => j.id === job.id)!;
    expect(erroredJob.lastStatus).toBe("error");
    expect(erroredJob.lastError).toContain("Local CLI session expired");

    // Upsert an Inbox item & convert to an active Agent Task in one click
    const upserted = controller.upsertInboxItem({
      sourceKey: "outlook:msg-999",
      source: "Outlook",
      title: "Fix webhook retry timeout",
      summary: "Customer reported 504 on invoice webhook.",
      priority: "high",
      suggestedProjectName: "billing-api",
      suggestedPrompt: "Inspect webhook retry timeout config and add unit tests.",
      sourceUrl: "https://outlook.office.com/mail/id/999",
    });
    expect(upserted.ok).toBe(true);

    const converted = await controller.convertInboxItemToTask(upserted.item!.id);
    expect(converted.ok).toBe(true);
    expect(converted.taskId).toBeTruthy();
    expect(converted.item?.status).toBe("converted");
    expect(converted.item?.relatedTaskId).toBe(converted.taskId);
    expect(launchedWorkerPrompts).toHaveLength(1);
    expect(launchedWorkerPrompts[0]).toContain("Fix webhook retry timeout");
    expect(launchedWorkerPrompts[0]).toContain("Inspect webhook retry timeout config");
    expect(launchedWorkerCwds[0]).toBe(project.path);

    // Also test General (no project) one-click conversion
    const generalItem = controller.upsertInboxItem({
      sourceKey: "slack:dm-77",
      source: "Slack",
      title: "Reply to weekly sync agenda",
      summary: "Add Q4 milestones to agenda",
      priority: "medium",
    }).item!;
    const generalConverted = await controller.convertInboxItemToTask(generalItem.id, {
      projectId: null,
    });
    expect(generalConverted.ok).toBe(true);
    expect(generalConverted.item?.status).toBe("converted");
    expect(launchedWorkerPrompts).toHaveLength(2);

    // Verify RemoteBridgeServer REST endpoints for /api/inbox and /api/jobs
    const remote = new RemoteBridgeServer(controller, { port: 0, token: "test-secret-token-123456" });
    const status = await remote.start({ port: 0, token: "test-secret-token-123456" });
    try {
      const base = `http://127.0.0.1:${status.port}`;
      const auth = { Authorization: `Bearer ${status.token}`, "Content-Type": "application/json" };

      const getInbox = await fetch(`${base}/api/inbox`, { headers: auth });
      expect(getInbox.status).toBe(200);
      const inboxBody = (await getInbox.json()) as { ok: boolean; items: unknown[] };
      expect(inboxBody.ok).toBe(true);
      expect(inboxBody.items.length).toBe(2);

      const postInbox = await fetch(`${base}/api/inbox`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          sourceKey: "api:item-1",
          source: "Custom",
          title: "Posted via REST API",
          priority: "low",
        }),
      });
      expect(postInbox.status).toBe(200);

      const getJobs = await fetch(`${base}/api/jobs`, { headers: auth });
      expect(getJobs.status).toBe(200);
      const jobsBody = (await getJobs.json()) as { ok: boolean; jobs: unknown[] };
      expect(jobsBody.ok).toBe(true);
      expect(jobsBody.jobs.length).toBe(1);
    } finally {
      await remote.stop();
      await controller.shutdown();
    }
  });
});

describe("Inbox item chat quoting helpers & prompt integration", () => {
  const sampleProject: Project = {
    id: "proj-billing",
    name: "billing-api",
    path: "/workspace/billing-api",
    colorHex: "#3B82F6",
    gitBranch: "main",
    addedAt: "2026-12-01T00:00:00.000Z",
  };

  const sampleTask: AgentTask = {
    id: "task-7",
    taskNumber: 7,
    title: "Fix webhook retry",
    summary: "Working on exponential backoff",
    projectId: sampleProject.id,
    projectName: sampleProject.name,
    projectPath: sampleProject.path,
    status: "running",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:05:00.000Z",
  };

  const sampleItem: InboxItem = {
    id: "inbox-quote-1",
    sourceKey: "teams:msg-404",
    source: "Teams",
    title: "Confirm production cutover schedule",
    summary: "Release team asked if 21:00 JST works.",
    priority: "high",
    status: "open",
    sender: "Alex Kim",
    channel: "Release Ops",
    dueAt: "2026-12-05T09:00:00.000Z",
    sourceUrl: "https://teams.microsoft.com/l/message/404",
    suggestedPrompt: "Draft a reply confirming 21:00 JST.",
    suggestedProjectId: sampleProject.id,
    suggestedProjectName: sampleProject.name,
    tags: ["release", "urgent"],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastSeenAt: "2026-12-04T00:00:00.000Z",
  };

  it("builds structured non-imperative quote metadata and chat attachment with safe URL filtering", () => {
    const metadata = buildInboxItemQuoteMetadata(sampleItem, {
      selectedProject: sampleProject,
      linkedTask: sampleTask,
    });
    expect(metadata).toContain("[Quoted Inbox Item]");
    expect(metadata).toContain("- Inbox Item ID: inbox-quote-1");
    expect(metadata).toContain("- Title: Confirm production cutover schedule");
    expect(metadata).toContain("- Source: Teams (Release Ops)");
    expect(metadata).toContain("- From: Alex Kim");
    expect(metadata).toContain("- Priority: high");
    expect(metadata).toContain("- Due: 2026-12-05T09:00:00.000Z");
    expect(metadata).toContain("- Original URL: https://teams.microsoft.com/l/message/404");
    expect(metadata).toContain("- Tags: release, urgent");
    expect(metadata).toContain('- Selected Project: billing-api (path="/workspace/billing-api", branch="main")');
    expect(metadata).toContain('- Linked Task: T7 (id=task-7, status=running, title="Fix webhook retry")');
    expect(metadata).toContain("Summary:\nRelease team asked if 21:00 JST works.");
    expect(metadata).toContain(
      "Suggested Action / Prompt (reference only):\nDraft a reply confirming 21:00 JST.",
    );
    expect(metadata).not.toContain("## Instructions");

    const att = buildInboxItemChatAttachment(sampleItem, { selectedProject: sampleProject });
    expect(att.kind).toBe("inboxItem");
    expect(att.id).toBe("inbox-quote:inbox-quote-1");
    expect(att.label).toBe("[Teams] Confirm production cutover schedule");
    expect(att.url).toBe("https://teams.microsoft.com/l/message/404");
    expect(att.inboxItemId).toBe("inbox-quote-1");
    expect(att.inboxSource).toBe("Teams");
    expect(att.inboxPriority).toBe("high");

    const unsafeAtt = buildInboxItemChatAttachment({
      ...sampleItem,
      sourceUrl: "javascript:alert(1)",
    });
    expect(unsafeAtt.url).toBeUndefined();
  });

  it("deduplicates repeated quotes of the same Inbox item while preserving distinct items and updates selected project", () => {
    const existingImg: ChatAttachment = {
      id: "img-1",
      kind: "image",
      label: "capture.png",
    };

    const quoteInitial = buildInboxItemChatAttachment(sampleItem);
    let list = upsertInboxItemAttachment([existingImg], quoteInitial);
    expect(list).toHaveLength(2);
    expect(list[1]?.metadataText).toContain("- Suggested Project: billing-api");

    // Clicking quote again after choosing a project updates in place without duplicating
    const quoteUpdated = buildInboxItemChatAttachment(sampleItem, {
      selectedProject: sampleProject,
    });
    list = upsertInboxItemAttachment(list, quoteUpdated);
    expect(list).toHaveLength(2);
    expect(list[1]?.metadataText).toContain("- Selected Project: billing-api");

    // Quoting a second distinct Inbox item appends alongside the first
    const secondItem: InboxItem = {
      ...sampleItem,
      id: "inbox-quote-2",
      sourceKey: "slack:msg-999",
      source: "Slack",
      title: "Review onboarding copy",
    };
    list = upsertInboxItemAttachment(list, buildInboxItemChatAttachment(secondItem));
    expect(list).toHaveLength(3);

    // Removing the first quote leaves image and second quote intact, and re-quoting works cleanly
    list = list.filter((a) => a.id !== quoteUpdated.id);
    expect(list).toHaveLength(2);
    list = upsertInboxItemAttachment(list, quoteUpdated);
    expect(list).toHaveLength(3);
  });

  it("injects quoted Inbox item metadata alongside explicit project mentions in orchestrator prompt", () => {
    const attachment = buildInboxItemChatAttachment(sampleItem, {
      selectedProject: sampleProject,
    });
    const built = buildOrchestratorPromptWithMetaOp({
      userText: "この件どう返信するのが良さそう？",
      attachments: [attachment],
      preferredLanguage: "ja",
      projects: [sampleProject],
      tasks: [sampleTask],
      messages: [],
      activeBrowserTab: null,
      explicitMentions: [
        {
          kind: "project",
          projectId: sampleProject.id,
          projectName: sampleProject.name,
          projectPath: sampleProject.path,
          projectColorHex: sampleProject.colorHex,
        },
      ],
    });

    expect(built.prompt).toContain("[Quoted Inbox Item]");
    expect(built.prompt).toContain("Confirm production cutover schedule");
    expect(built.prompt).toContain("[Explicitly Mentioned Context]");
    expect(built.prompt).toContain("@billing-api");
    expect(built.prompt).toContain("この件どう返信するのが良さそう？");
  });
});
