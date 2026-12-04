import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { runClaudeTurn, writeClaudeMcpConfig } from "../src/main/cli-agent-runner.js";

vi.mock("node:child_process", { spy: true });
vi.mock("../src/main/shell-env.js", () => ({
  enrichedEnvironment: () => ({}),
  resolveAgyExecutable: () => null,
  resolveClaudeExecutable: () => "claude",
}));

it.each([
  { mode: "new", sessionId: null },
  { mode: "resume", sessionId: "66b9e467-7de4-4afd-99de-de73b469c65b" },
])("passes the MCP path and prompt separately for a $mode Claude turn", ({ sessionId }) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "conductor claude "));
  try {
    const mcpConfigPath = writeClaudeMcpConfig(
      cwd,
      "http://127.0.0.1:3000/mcp",
      "test-token",
      "MCP 設定.json",
    );
    const prompt = "今回は計画のみ 作成してください。\n--print は依頼文の一部です。";
    const child = Object.assign(new ChildProcess(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const spawnMock = vi.mocked(spawn).mockReturnValueOnce(child);

    runClaudeTurn({ cwd, prompt, mcpConfigPath, sessionId }, {});

    const [command, argv] = spawnMock.mock.lastCall!;
    expect(command).toBe("claude");
    expect(argv.slice(argv.indexOf("--mcp-config"))).toEqual([
      "--mcp-config",
      mcpConfigPath,
      ...(sessionId ? ["--resume", sessionId] : []),
      "--",
      prompt,
    ]);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
