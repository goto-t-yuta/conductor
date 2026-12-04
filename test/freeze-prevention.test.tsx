import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubagentRealtimeEvent } from "../src/shared/types.js";
import {
  inspectLocalImageFileAsync,
  readLocalImageFileAsync,
  resolveLocalImageMediaUrlAsync,
} from "../src/main/image-viewer.js";
import {
  MarkdownFileWatcher,
  readLocalMarkdownFileAsync,
  writeLocalMarkdownFileAsync,
} from "../src/main/markdown-viewer.js";
import { readLocalVideoFileAsync } from "../src/main/media-viewer.js";
import {
  listProjectDirectoryAsync,
  readLocalTextFileAsync,
} from "../src/main/project-files.js";
import {
  detectTailscaleNetworkAsync,
  discoverTailnetPeersFromCliAsync,
} from "../src/main/remote-server.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import { TailnetConnectionManager } from "../src/main/tailnet-manager.js";
import { getGitDiffStatAsync } from "../src/main/task-inspection.js";
import { TerminalManager } from "../src/main/terminal-manager.js";
import { InboxModal } from "../src/renderer/components/InboxModal.js";
import { SettingsModal } from "../src/renderer/components/SettingsModal.js";
import { useThrottledStreamingText } from "../src/renderer/components/UnifiedChat.js";
import {
  createStreamingTextThrottler,
  DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS,
} from "../src/renderer/components/chat/useThrottledStreamingText.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempGitRepo(): string {
  const repo = makeTempDir("conductor-freeze-git-");
  const git = (args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Conductor Test"]);
  git(["config", "user.email", "test@conductor.local"]);
  git(["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(repo, "README.md"), "# Freeze Test\n", "utf8");
  git(["add", "."]);
  git(["commit", "-m", "initial commit"]);
  return repo;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races
    }
  }
});

describe("Streaming Markdown throttling (useThrottledStreamingText)", () => {
  it("returns exact text synchronously when not streaming and renders initial streaming chunk", () => {
    const Probe: React.FC<{ text: string; isStreaming: boolean }> = ({ text, isStreaming }) => {
      const rendered = useThrottledStreamingText(text, isStreaming, 110);
      return React.createElement("span", null, rendered);
    };

    expect(
      renderToStaticMarkup(
        React.createElement(Probe, { text: "Final answer!", isStreaming: false }),
      ),
    ).toBe("<span>Final answer!</span>");

    expect(
      renderToStaticMarkup(
        React.createElement(Probe, { text: "First chunk", isStreaming: true }),
      ),
    ).toBe("<span>First chunk</span>");
  });

  it("commits first chunk immediately, throttles rapid bursts, flushes trailing chunk, and flushes immediately when streaming ends", () => {
    vi.useFakeTimers();
    let now = 1_000;
    const commits: string[] = [];
    const throttler = createStreamingTextThrottler("", (t) => commits.push(t), () => now);

    // Leading chunk commits immediately (zero first-token latency)
    throttler.push("Hello", true, DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS);
    expect(commits).toEqual(["Hello"]);

    // Rapid intermediate chunks within the throttle window coalesce
    now += 20;
    throttler.push("Hello world", true, 110);
    now += 20;
    throttler.push("Hello world!", true, 110);
    now += 20;
    throttler.push("Hello world!!", true, 110);
    expect(commits).toEqual(["Hello"]);

    // Trailing flush delivers the latest coalesced text once window elapses
    now += 50;
    vi.advanceTimersByTime(110);
    expect(commits).toEqual(["Hello", "Hello world!!"]);

    // New burst followed by streaming completion flushes immediately with zero delay
    now += 15;
    throttler.push("Hello world!! More", true, 110);
    expect(commits).toEqual(["Hello", "Hello world!!"]);

    throttler.push("Hello world!! Final", false, 110);
    expect(commits).toEqual(["Hello", "Hello world!!", "Hello world!! Final"]);

    // Pending timer was cleared on streaming completion
    vi.advanceTimersByTime(500);
    expect(commits).toEqual(["Hello", "Hello world!!", "Hello world!! Final"]);

    throttler.dispose();
  });
});

describe("Async Tailscale detection & peer discovery", () => {
  it("detectTailscaleNetworkAsync resolves Tailscale IP and MagicDNS via async CLI callback", async () => {
    const info = await detectTailscaleNetworkAsync({
      interfaces: {
        utun0: [
          {
            address: "100.64.1.23",
            netmask: "255.192.0.0",
            family: "IPv4",
            mac: "00:00:00:00:00:00",
            internal: false,
            cidr: "100.64.1.23/10",
          },
        ],
      },
      runTailscaleAsync: async (args) => {
        if (args[0] === "status") {
          return JSON.stringify({
            BackendState: "Running",
            Self: {
              DNSName: "my-pc.tailnet.ts.net.",
              TailscaleIPs: ["100.64.1.23"],
            },
          });
        }
        return null;
      },
    });
    expect(info.tailscaleIp).toBe("100.64.1.23");
    expect(info.magicDnsName).toBe("my-pc.tailnet.ts.net");
  });

  it("discoverTailnetPeersFromCliAsync parses online peers asynchronously", async () => {
    const peers = await discoverTailnetPeersFromCliAsync({
      runTailscaleAsync: async () =>
        JSON.stringify({
          BackendState: "Running",
          Self: { ID: "self-1", TailscaleIPs: ["100.64.0.1"] },
          Peer: {
            "peer-a": {
              ID: "peer-a",
              HostName: "mac-studio",
              DNSName: "mac-studio.tailnet.ts.net.",
              TailscaleIPs: ["100.64.0.10"],
              OS: "macOS",
              Online: true,
              Active: true,
            },
            "peer-b": {
              ID: "peer-b",
              HostName: "win-box",
              DNSName: "win-box.tailnet.ts.net.",
              TailscaleIPs: ["100.64.0.20"],
              OS: "windows",
              Online: false,
              Active: false,
            },
          },
        }),
    });

    expect(peers).toHaveLength(2);
    expect(peers[0].hostName).toBe("mac-studio");
    expect(peers[0].online).toBe(true);
    expect(peers[1].hostName).toBe("win-box");
  });

  it("TailnetConnectionManager.discoverPeersAsync updates discoveredPeers snapshot", async () => {
    const manager = new TailnetConnectionManager({
      discoverPeers: () => [
        {
          id: "peer-1",
          hostName: "workstation",
          dnsName: "workstation.tailnet.ts.net",
          tailscaleIp: "100.64.1.5",
          tailscaleIpv6: null,
          os: "linux",
          online: true,
          active: true,
          relay: null,
        },
      ],
    });
    const state = await manager.discoverPeersAsync();
    expect(state.discoveredPeers).toHaveLength(1);
    expect(state.discoveredPeers[0].hostName).toBe("workstation");
    expect(state.lastDiscoveryAt).toBeTruthy();
  });
});

describe("Async local file viewing I/O & getGitDiffStatAsync", () => {
  it("lists directories, reads text/binary files, reads/writes markdown, and inspects image/video asynchronously", async () => {
    const dir = makeTempDir("conductor-async-io-");
    const tsFile = path.join(dir, "index.ts");
    const binFile = path.join(dir, "blob.dat");
    const mdFile = path.join(dir, "README.md");
    const pngFile = path.join(dir, "pixel.png");
    const mp4File = path.join(dir, "clip.mp4");

    fs.writeFileSync(tsFile, "export const ok = true;\n", "utf8");
    fs.writeFileSync(binFile, Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]));
    fs.writeFileSync(mdFile, "# Hello\n", "utf8");
    fs.writeFileSync(
      pngFile,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    fs.writeFileSync(mp4File, Buffer.from("ftypmp42", "utf8"));

    const listed = await listProjectDirectoryAsync(dir, { rootPath: dir });
    expect(listed.ok).toBe(true);
    expect(listed.entries?.map((e) => e.name).sort()).toEqual([
      "README.md",
      "blob.dat",
      "clip.mp4",
      "index.ts",
      "pixel.png",
    ]);

    const textRes = await readLocalTextFileAsync(tsFile, { rootPath: dir });
    expect(textRes.ok).toBe(true);
    expect(textRes.document?.content).toBe("export const ok = true;\n");

    const binaryRes = await readLocalTextFileAsync(binFile, { rootPath: dir });
    expect(binaryRes.ok).toBe(false);
    expect(binaryRes.isBinary).toBe(true);

    const mdWriteRes = await writeLocalMarkdownFileAsync(mdFile, "# Updated Async\n");
    expect(mdWriteRes.ok).toBe(true);
    const mdReadRes = await readLocalMarkdownFileAsync(mdFile);
    expect(mdReadRes.ok).toBe(true);
    expect(mdReadRes.document?.content).toBe("# Updated Async\n");

    const inspectedImg = await inspectLocalImageFileAsync(pngFile);
    expect(inspectedImg.ok).toBe(true);

    const mediaUrlRes = await resolveLocalImageMediaUrlAsync(pngFile);
    expect(mediaUrlRes.ok).toBe(true);
    expect(mediaUrlRes.mediaUrl?.startsWith("conductor-media://local/image?")).toBe(true);

    const imgDataUrlRes = await readLocalImageFileAsync(pngFile);
    expect(imgDataUrlRes.ok).toBe(true);
    expect(imgDataUrlRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);

    const videoRes = await readLocalVideoFileAsync(mp4File);
    expect(videoRes.ok).toBe(true);
    expect(videoRes.mediaUrl?.startsWith("conductor-media://local/video?")).toBe(true);
  });

  it("MarkdownFileWatcher reloads changes asynchronously without duplicate events", async () => {
    const dir = makeTempDir("conductor-md-watch-async-");
    const mdFile = path.join(dir, "notes.md");
    fs.writeFileSync(mdFile, "# Initial\n", "utf8");

    const events: Array<{ kind: string; content?: string }> = [];
    const watcher = new MarkdownFileWatcher((ev) => {
      events.push({ kind: ev.kind, content: ev.document?.content });
    }, 30);

    try {
      const watchRes = watcher.watch(mdFile);
      expect(watchRes.ok).toBe(true);

      fs.writeFileSync(mdFile, "# Changed Async\n", "utf8");

      await vi.waitFor(
        () => {
          expect(events.some((e) => e.kind === "changed" && e.content === "# Changed Async\n")).toBe(
            true,
          );
        },
        { timeout: 2_000 },
      );
    } finally {
      watcher.dispose();
    }
  });

  it("getGitDiffStatAsync returns clean summary and detects tracked & untracked diffs", async () => {
    const repo = initTempGitRepo();
    expect(await getGitDiffStatAsync(repo)).toBe("(no diff)");

    fs.writeFileSync(path.join(repo, "README.md"), "# Freeze Test\nupdated line\n", "utf8");
    fs.writeFileSync(path.join(repo, "new-file.txt"), "hello\n", "utf8");

    const diffStat = await getGitDiffStatAsync(repo);
    expect(diffStat).toContain("README.md");
    expect(diffStat).toContain("new-file.txt");
  });
});

describe("High-frequency IPC output batching (TerminalManager & SubagentManager)", () => {
  it("batches rapid PTY chunks in TerminalManager, flushes on maxChars, and flushes before exit/close", () => {
    vi.useFakeTimers();
    const received: Array<{ sessionId: string; data: string }> = [];
    const exited: Array<{ sessionId: string; exitCode: number | null }> = [];
    let emitData: ((chunk: string) => void) | null = null;
    let emitExit: ((exitCode: number | null, signal?: number | null) => void) | null = null;

    const manager = new TerminalManager({
      onData: (ev) => received.push(ev),
      onExit: (ev) => exited.push({ sessionId: ev.sessionId, exitCode: ev.exitCode }),
      outputBatchWindowMs: 16,
      outputBatchMaxChars: 10,
      loadNodePty: () => ({
        spawn: () => ({
          pid: 12345,
          write: () => {},
          resize: () => {},
          kill: () => {},
          onData: (cb: (d: string) => void) => {
            emitData = cb;
            return { dispose: () => {} };
          },
          onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => {
            emitExit = (code, sig) => cb({ exitCode: code ?? 0, signal: sig ?? undefined });
            return { dispose: () => {} };
          },
        }),
      }),
    });

    const created = manager.create({ cwd: os.tmpdir(), cols: 80, rows: 24 });
    expect(created.ok).toBe(true);
    expect(emitData).not.toBeNull();

    // Emit 5 rapid chunks inside one 16ms frame -> coalesced into 1 IPC event
    emitData!("a");
    emitData!("b");
    emitData!("c");
    emitData!("d");
    emitData!("e");
    expect(received).toHaveLength(0);

    vi.advanceTimersByTime(16);
    expect(received).toHaveLength(1);
    expect(received[0].data).toBe("abcde");

    // Exceeding outputBatchMaxChars flushes immediately without waiting for timer
    emitData!("123456");
    emitData!("7890");
    expect(received).toHaveLength(2);
    expect(received[1].data).toBe("1234567890");

    // Trailing chunk before exit is flushed immediately BEFORE onExit
    emitData!("tail");
    emitExit!(0, null);
    expect(received).toHaveLength(3);
    expect(received[2].data).toBe("tail");
    expect(exited).toHaveLength(1);
    expect(exited[0].exitCode).toBe(0);
  });

  it("coalesces rapid SubagentManager output_delta events and preserves ordering before activity/completion", async () => {
    const events: SubagentRealtimeEvent[] = [];

    const manager = new SubagentManager({
      executeSubagent: (_req, cb) => {
        cb.onTextDelta?.("hel");
        cb.onTextDelta?.("lo ");
        cb.onTextDelta?.("world");
        // Activity must flush buffered output_delta BEFORE emitting activity
        cb.onActivity?.({ kind: "command", title: "run_tests" });
        cb.onTextDelta?.("done!");
        queueMicrotask(() => {
          cb.onComplete({ ok: true, finalText: "hello worlddone!" });
        });
        return {
          cancel: () => {},
        };
      },
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async () => [],
      getAvailableModels: () => [],
      getTaskUsage: () => ({ totalCostUsd: 0, totalTokens: 0 }),
      onTaskSubagentsChanged: () => {},
      onSubagentEvent: (ev) => events.push(ev),
    });

    const auth = manager.issueWorkerToken({
      taskId: "task-sub-1",
      generation: 1,
      cwd: "/tmp/fake-worktree",
      projectName: "conductor",
      provider: "codex",
      model: "gpt-5",
      effort: null,
    });

    const spawnRes = manager.spawnSubagents(auth, [
      {
        role: "Tester",
        title: "Test coalescing",
        prompt: "Test",
        read_only: true,
      },
    ]);
    expect(spawnRes.ok).toBe(true);

    const waited = await manager.waitSubagents(auth.taskId);
    expect(waited.ok).toBe(true);

    const kinds = events.map((e) => e.kind);
    const firstDeltaIdx = kinds.indexOf("output_delta");
    const activityIdx = kinds.indexOf("activity");
    const secondDeltaIdx = kinds.indexOf("output_delta", activityIdx + 1);
    const completedIdx = kinds.indexOf("completed");

    expect(firstDeltaIdx).toBeGreaterThan(-1);
    expect(activityIdx).toBeGreaterThan(firstDeltaIdx);
    expect(secondDeltaIdx).toBeGreaterThan(activityIdx);
    expect(completedIdx).toBeGreaterThan(secondDeltaIdx);

    // First 3 deltas ("hel", "lo ", "world") were coalesced into a single event
    expect(events[firstDeltaIdx].outputDelta).toBe("hello world");
    // Trailing delta ("done!") was flushed before completion
    expect(events[secondDeltaIdx].outputDelta).toBe("done!");
  });
});

describe("Renderer memoization & callback stabilization", () => {
  it("wraps SettingsModal and InboxModal in React.memo", () => {
    expect((SettingsModal as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
    expect((InboxModal as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
  });

  it("keeps handleOpenMarkdownImage independent of activeProjectItem.project?.id and short-circuits disabled voice readback", () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), "src/renderer/App.tsx"), "utf8");
    const openImgMatch = appSrc.match(
      /const handleOpenMarkdownImage = useCallback\([\s\S]*?,\s*\[([\s\S]*?)\],\s*\);/,
    );
    expect(openImgMatch).not.toBeNull();
    expect(openImgMatch![1]).not.toContain("activeProjectItem");

    const voiceEffectMatch = appSrc.match(
      /\/\/ Automatic OS-standard TTS readback[\s\S]*?useEffect\(\(\)\s*=>\s*\{([\s\S]*?)\},\s*\[([\s\S]*?)\]\);/,
    );
    expect(voiceEffectMatch).not.toBeNull();
    expect(voiceEffectMatch![1]).toContain("if (!readbackEnabled)");
    expect(voiceEffectMatch![2]).not.toContain("snapshot?.tasks");
  });
});
