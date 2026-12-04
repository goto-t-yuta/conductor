import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearShellEnvCache, enrichedEnvironment } from "../src/main/shell-env.js";
import { StateStore } from "../src/main/state-store.js";
import { formatAgentProviderLabel } from "../src/shared/provider-labels.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  reconcileQuestionItems,
  stabilizeStringArray,
  stabilizeTaskWorktreeMappings,
} from "../src/renderer/hooks/useRightPaneStabilizers.js";
import { MediaLruCache } from "../src/renderer/lib/media-lru-cache.js";
import type { AgentTask, AppSnapshot } from "../src/shared/types.js";
import type { QuestionItem } from "../src/renderer/lib/questions.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearShellEnvCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
});

describe("Refactor & performance optimization regressions", () => {
  it("caches enrichedEnvironment default PATH and returns isolated copies per call", () => {
    clearShellEnvCache();
    const first = enrichedEnvironment();
    const second = enrichedEnvironment();

    expect(first).not.toBe(second);
    const pathKey = process.platform === "win32" ? "Path" : "PATH";
    expect(second[pathKey] ?? second.PATH).toBe(first[pathKey] ?? first.PATH);

    // Mutating returned env must not pollute subsequent calls
    first.__CONDUCTOR_TEST_MUTATION__ = "mutated";
    const third = enrichedEnvironment();
    expect(third.__CONDUCTOR_TEST_MUTATION__).toBeUndefined();
  });

  it("persists compact JSON in StateStore while preserving load/reload fidelity", () => {
    const dir = makeTempDir("conductor-compact-state-");
    const store = new StateStore(dir, { writerId: "perf-test" });
    const initial = store.load();
    const res = store.save({
      ...initial,
      preferredLanguage: "en",
    });
    expect(res.ok).toBe(true);

    const raw = fs.readFileSync(path.join(dir, "state.json"), "utf8");
    expect(raw.includes("\n  \"")).toBe(false);

    const reloaded = new StateStore(dir, { writerId: "perf-test-2" }).load();
    expect(reloaded.preferredLanguage).toBe("en");
  });

  it("formats canonical agent provider labels", () => {
    expect(formatAgentProviderLabel("codex")).toBe("Codex");
    expect(formatAgentProviderLabel("agy")).toBe("AGY");
    expect(formatAgentProviderLabel("claude")).toBe("Claude");
    expect(formatAgentProviderLabel(undefined)).toBe("Codex");
  });

  it("stabilizes question items, string arrays, and task worktree mappings via structural sharing", () => {
    const baseQ: QuestionItem = {
      id: "q-1",
      userMessageId: "u-1",
      replyMessageId: "r-1",
      targetMessageId: "r-1",
      questionSnippet: "Question 1",
      detailLine: "Waiting",
      status: "streaming",
      latestToolLabel: null,
      hasRunningTool: false,
      replyPreview: null,
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
      sequenceNumber: 1,
      isUnread: false,
    };
    const qArr1 = [baseQ];
    const qArr2 = [{ ...baseQ }];
    expect(reconcileQuestionItems(qArr1, qArr2)).toBe(qArr1);

    const qArrChanged = [{ ...baseQ, isUnread: true }];
    const reconciled = reconcileQuestionItems(qArr1, qArrChanged);
    expect(reconciled).not.toBe(qArr1);
    expect(reconciled[0].isUnread).toBe(true);

    const files1 = ["/a/README.md", "/b/SPEC.md"];
    expect(stabilizeStringArray(files1, ["/a/README.md", "/b/SPEC.md"])).toBe(files1);
    expect(stabilizeStringArray(files1, ["/a/README.md"])).not.toBe(files1);

    const taskBase: AgentTask = {
      id: "t-1",
      taskNumber: 1,
      title: "Demo",
      summary: "Demo",
      projectId: "p-1",
      projectName: "proj",
      projectPath: "/tmp/proj",
      worktreePath: "/tmp/wt-1",
      status: "running",
      currentStep: "step 1",
      workerThreadId: null,
      activeTurnId: null,
      previewURL: null,
      latestOutput: "line 1",
      activities: [],
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
    };
    const m1 = stabilizeTaskWorktreeMappings([], [taskBase]);
    const m2 = stabilizeTaskWorktreeMappings(m1, [
      { ...taskBase, currentStep: "step 2", latestOutput: "line 2" },
    ]);
    expect(m2).toBe(m1);

    const m3 = stabilizeTaskWorktreeMappings(m2, [
      { ...taskBase, worktreePath: "/tmp/wt-2" },
    ]);
    expect(m3).not.toBe(m2);
  });

  it("evicts oldest entries in MediaLruCache and deduplicates in-flight loads", async () => {
    let calls = 0;
    const cache = new MediaLruCache<{ filePath: string; value: string }, { ok: boolean; filePath: string; value?: string }>({
      maxEntries: 2,
      getDefaultLoader: () => undefined,
      toSuccessResult: (e) => ({ ok: true, filePath: e.filePath, value: e.value }),
      fromLoaderResult: (r, target) => (r.ok && r.value ? { filePath: r.filePath || target, value: r.value } : null),
      toErrorResult: (target) => ({ ok: false, filePath: target }),
      unavailableLoaderError: "unavailable",
      defaultLoadError: "failed",
    });

    const loader = async (target: string) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, filePath: target, value: `val:${target}` };
    };

    const [a, b] = await Promise.all([
      cache.load({ target: "/a.png", cacheKey: "/a.png", loader }),
      cache.load({ target: "/a.png", cacheKey: "/a.png", loader }),
    ]);
    expect(calls).toBe(1);
    expect(a.value).toBe("val:/a.png");
    expect(b.value).toBe("val:/a.png");

    await cache.load({ target: "/b.png", cacheKey: "/b.png", loader });
    await cache.load({ target: "/c.png", cacheKey: "/c.png", loader });
    expect(cache.size()).toBe(2);
    expect(cache.get("/a.png")).toBeNull();
    expect(cache.get("/b.png")?.value).toBe("val:/b.png");
    expect(cache.get("/c.png")?.value).toBe("val:/c.png");
  });

  it("detects subagent depth changes in reconcileAppSnapshot", () => {
    const baseSnapshot = {
      projects: [],
      scanRoots: [],
      tasks: [
        {
          id: "t-1",
          taskNumber: 1,
          title: "Task",
          summary: "Summary",
          projectId: "p-1",
          projectName: "proj",
          projectPath: "/tmp/proj",
          status: "running",
          currentStep: null,
          workerThreadId: null,
          activeTurnId: null,
          previewURL: null,
          latestOutput: "",
          activities: [],
          subagents: [
            {
              id: "sub-1",
              parentTaskId: "t-1",
              depth: 1,
              role: "Worker",
              title: "Sub",
              status: "running",
              provider: "codex",
              model: null,
              modelTier: "balanced",
              workspaceMode: "shared",
              readOnly: false,
              ownedPaths: [],
              currentStep: null,
              outputPreview: "",
              changedFiles: [],
              violationPaths: [],
              recentActivities: [],
              activityCount: 0,
              createdAt: "2026-12-03T00:00:00.000Z",
              startedAt: "2026-12-03T00:00:00.000Z",
              finishedAt: null,
              updatedAt: "2026-12-03T00:00:00.000Z",
            },
          ],
          createdAt: "2026-12-03T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
      ],
      messages: [],
      activeChatSessionId: "s-1",
      chatSessions: [],
      browserTabs: [],
      activeBrowserTabId: null,
      isPickingElement: false,
      showTaskSidebar: true,
      showBrowserPane: false,
      isConnected: true,
      connectionStatus: "ready",
      activeResponderCount: 0,
      providers: {
        codex: { id: "codex", label: "Codex", available: true, detail: "", models: [] },
        agy: { id: "agy", label: "AGY", available: false, detail: "", models: [] },
        claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
      },
      chatProvider: "codex",
      workerProvider: "codex",
      models: [],
      chatModel: "gpt-5",
      chatEffort: "low",
      workerModel: "gpt-5",
      workerEffort: "medium",
      defaultIntegrationMode: "feature-branch",
      autoLandOnComplete: true,
      preferredLanguage: "ja",
    } as unknown as AppSnapshot;

    const sameCopy = structuredClone(baseSnapshot);
    const reconciledSame = reconcileAppSnapshot(baseSnapshot, sameCopy);
    expect(reconciledSame).toBe(baseSnapshot);

    const depthChanged = structuredClone(baseSnapshot);
    (depthChanged.tasks[0].subagents![0] as unknown as { depth: number }).depth = 2;
    const reconciledDiff = reconcileAppSnapshot(baseSnapshot, depthChanged);
    expect(reconciledDiff).not.toBe(baseSnapshot);
    expect((reconciledDiff.tasks[0].subagents![0] as unknown as { depth: number }).depth).toBe(2);
  });
});
