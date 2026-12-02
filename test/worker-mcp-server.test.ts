import { afterEach, describe, expect, it } from "vitest";
import {
  LocalMCPServer,
  conductorMCPTools,
  workerSubagentMCPTools,
} from "../src/main/local-mcp-server.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";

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
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

describe("LocalMCPServer /mcp vs /mcp/worker isolation and Worker MCP E2E", () => {
  let server: LocalMCPServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("isolates Orchestrator tools (/mcp) from Parent Worker subagent tools (/mcp/worker)", async () => {
    const completions = new Map<string, (text: string) => void>();
    const manager = new SubagentManager({
      executeSubagent: (req, cb) => {
        completions.set(req.subagentId, (text) =>
          cb.onComplete({ ok: true, finalText: text }),
        );
        return { cancel: () => {} };
      },
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async () => [],
    });

    server = new LocalMCPServer(
      conductorMCPTools(),
      async () => ({ text: JSON.stringify({ ok: true }) }),
      {
        workerEndpoint: {
          tools: workerSubagentMCPTools(),
          validateToken: (token, expected) => manager.validateWorkerToken(token, expected),
          handler: async (name, args, auth) => {
            if (name === "spawn_subagents") {
              const res = manager.spawnSubagents(
                auth,
                (args.subagents as Array<{ role: string; title: string; prompt: string; owned_paths?: string[]; read_only?: boolean }>) ?? [],
              );
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            if (name === "get_subagent_status") {
              const runs = manager.getSubagentStatus(
                auth.taskId,
                typeof args.subagent_id === "string" ? args.subagent_id : undefined,
              );
              return { text: JSON.stringify({ ok: true, subagents: runs }) };
            }
            if (name === "wait_subagents") {
              const res = await manager.waitSubagents(auth.taskId, {
                subagentIds: Array.isArray(args.subagent_ids)
                  ? (args.subagent_ids as string[])
                  : undefined,
                mode: args.mode === "any" ? "any" : "all",
              });
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            if (name === "cancel_subagent") {
              const res = await manager.cancelSubagent(
                auth.taskId,
                String(args.subagent_id ?? ""),
                typeof args.reason === "string" ? args.reason : undefined,
              );
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            return { text: "unknown", isError: true };
          },
        },
      },
    );

    const orchUrl = await server.start();
    const auth = manager.issueWorkerToken({
      taskId: "task-e2e",
      generation: 1,
      cwd: "/tmp/worktree",
      projectName: "demo",
      provider: "claude",
      model: "sonnet",
      effort: "medium",
    });
    const workerUrlWithToken = server.getWorkerUrl({
      taskId: "task-e2e",
      generation: 1,
      token: auth.token,
    })!;
    const workerBaseUrl = server.getWorkerUrl()!;

    // 1. /mcp exposes Orchestrator tools (e.g. start_worker), NOT spawn_subagents
    const orchList = await postJsonRpc(
      orchUrl,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect(orchList.status).toBe(200);
    const orchToolNames = ((orchList.body.result as { tools: Array<{ name: string }> }).tools).map(
      (t) => t.name,
    );
    expect(orchToolNames).toContain("start_worker");
    expect(orchToolNames).not.toContain("spawn_subagents");

    // 2. /mcp/worker exposes ONLY worker subagent tools, NOT start_worker or browser_*
    const workerList = await postJsonRpc(
      workerUrlWithToken,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    );
    expect(workerList.status).toBe(200);
    const workerTools = (
      workerList.body.result as {
        tools: Array<{
          name: string;
          inputSchema: {
            properties?: Record<string, { items?: { properties?: Record<string, unknown> } }>;
          };
        }>;
      }
    ).tools;
    const workerToolNames = workerTools.map((t) => t.name);
    expect(workerToolNames.sort()).toEqual([
      "cancel_subagent",
      "get_subagent_status",
      "spawn_subagents",
      "wait_subagents",
    ]);
    const spawnTool = workerTools.find((t) => t.name === "spawn_subagents")!;
    const spawnItemProps = spawnTool.inputSchema.properties?.subagents?.items?.properties ?? {};
    expect("timeout_sec" in spawnItemProps).toBe(false);
    const waitTool = workerTools.find((t) => t.name === "wait_subagents")!;
    expect("timeout_sec" in (waitTool.inputSchema.properties ?? {})).toBe(true);

    // 3. Invalid or wrong-generation worker token on /mcp/worker returns HTTP 403
    const badGenUrl = server.getWorkerUrl({
      taskId: "task-e2e",
      generation: 99,
      token: auth.token,
    })!;
    const badGenRes = await postJsonRpc(badGenUrl, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    expect(badGenRes.status).toBe(403);

    // 4. Codex-style global bearer + args.worker_token flow works end-to-end
    const spawnCall = await postJsonRpc(
      workerBaseUrl,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "spawn_subagents",
          arguments: {
            worker_token: auth.token,
            subagents: [
              {
                role: "Tree",
                title: "Build Tree.tsx",
                prompt: "Create Tree.tsx",
                owned_paths: ["src/Tree.tsx"],
              },
              {
                role: "Car",
                title: "Build Car.tsx",
                prompt: "Create Car.tsx",
                owned_paths: ["src/Car.tsx"],
              },
            ],
          },
        },
      },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect(spawnCall.status).toBe(200);
    const spawnResult = spawnCall.body.result as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
    expect(spawnResult.isError).toBe(false);
    const spawnedJson = JSON.parse(spawnResult.content[0]!.text) as {
      ok: boolean;
      subagents: Array<{ subagent_id: string; status: string }>;
    };
    expect(spawnedJson.ok).toBe(true);
    expect(spawnedJson.subagents).toHaveLength(2);
    const [treeId, carId] = spawnedJson.subagents.map((s) => s.subagent_id);

    // Non-blocking get_subagent_status via URL token (AGY/Claude style)
    const statusCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_subagent_status", arguments: {} },
    });
    const statusPayload = JSON.parse(
      (statusCall.body.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; subagents: Array<{ id: string }> };
    expect(statusPayload.subagents.map((s) => s.id)).toEqual([treeId, carId]);

    // Cancel Car, complete Tree, and wait_subagents
    await Promise.resolve();
    await Promise.resolve();
    const cancelCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "cancel_subagent",
        arguments: { subagent_id: carId, reason: "No longer needed" },
      },
    });
    expect((cancelCall.body.result as { isError: boolean }).isError).toBe(false);

    completions.get(treeId!)?.("Tree built!");
    const waitCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "wait_subagents", arguments: { mode: "all" } },
    });
    const waitPayload = JSON.parse(
      (waitCall.body.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; subagents: Array<{ subagent_id: string; status: string }> };
    expect(waitPayload.ok).toBe(true);
    expect(waitPayload.subagents.find((s) => s.subagent_id === treeId)?.status).toBe("completed");
    expect(waitPayload.subagents.find((s) => s.subagent_id === carId)?.status).toBe("cancelled");

    // 5. Attempting tools/call with depth=1 is rejected
    const nestedCall = await postJsonRpc(
      workerBaseUrl,
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
          name: "spawn_subagents",
          arguments: {
            worker_token: auth.token,
            depth: 1,
            subagents: [{ role: "Nested", title: "Nested", prompt: "no", read_only: true }],
          },
        },
      },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect((nestedCall.body.result as { isError: boolean }).isError).toBe(true);
  });
});
