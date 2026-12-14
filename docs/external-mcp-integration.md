# External Assistant & Voice Gateway Integration (`send_to_main_chat`)

External assistants (such as **Yui / `yui-room` Voice Gateway**, Claude Desktop, or custom MCP clients) connect to Conductor's loopback Streamable HTTP MCP endpoint (`/mcp`, exported to `~/Library/Application Support/Conductor/conductor-data/claude-mcp.json`).

## Why Route Through Main Chat Instead of Direct `start_worker` / `send_to_worker`?

When an external voice assistant calls `start_worker` or `send_to_worker` directly, it often lacks Conductor's full workspace state (all registered projects, active/recent `T#` tasks, `needs_input` context, and recent Unified Chat conversation history), leading to wrong-project or wrong-task routing.

By calling **`send_to_main_chat`** instead:
1. The request is recorded directly in Conductor's **Main Chat** history (visible in Desktop UI, Mobile Web UI, and `search_chat_history`, optionally prefixed with `[source]` such as `[ユイ]`).
2. Conductor's Front-Desk Main Chat Orchestrator runs with full live context (discovered projects, active/recent tasks, recent chat transcript, and explicit `@project` / `@T#` mentions).
3. Conductor chooses the right action automatically (`start_worker`, `send_to_worker` on the matching task, read-only `get_task_detail`, browser/settings/pet control, or direct answer).

---

## Automatic MCP Scoping & Loop Protection

Conductor's `LocalMCPServer` distinguishes callers automatically:

| Caller | Connection | `send_to_main_chat` | Behavior |
| --- | --- | --- | --- |
| **External MCP clients** (e.g. `yui-room` via `claude-mcp.json`) | Bare `/mcp` (no `caller=orchestrator`, `lane`, `assistantMessageId`, `jobId`) | **Visible (first in `tools/list`) & executable** | `initialize` includes external-assistant routing `instructions`; `start_worker` / `send_to_worker` descriptions include a reminder to prefer `send_to_main_chat`. |
| **Conductor Main Chat Orchestrator** (Codex / AGY / Claude) | `/mcp?caller=orchestrator` (+ `lane` / `assistantMessageId`) | **Hidden from `tools/list` & blocked** (`orchestrator_self_recursion_blocked`) | Prevents Main Chat from recursively messaging itself while keeping original `start_worker` / `send_to_worker` descriptions intact. |
| **Background Project Workers** | `/mcp/worker` | **Blocked at runtime** (`worker_main_chat_dispatch_blocked`) | Prevents `Worker -> Main Chat -> Worker` loops; directs workers to `send_message_to_chat` / `request_user_action`. |

---

## Tool Reference

### `send_to_main_chat`

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `message` | `string` | Yes | User's request, follow-up, or question to post into Conductor Main Chat. |
| `source` | `string` | No | Caller label displayed in Main Chat history (e.g. `"ユイ"`, `"yui"`, `"voice-gateway"`). |
| `context` | `string` | No | Optional brief background context from the external conversation. |
| `project_name` | `string` | No | Soft project name/path hint (attaches `@project` mention chip if matched; never fails if unmatched). |
| `task_id` | `string` | No | Soft task ID (`UUID` or `T#`) hint (attaches `@T#` mention chip if matched; never fails if unmatched). |
| `client_message_id` | `string` | No | Idempotency key (e.g. voice turn ID) so retries never post duplicates. |
| `wait_for_reply` | `boolean` | No | Default `false` (returns immediately with `status: "dispatched"` for low-latency voice UX). Set `true` to wait for Conductor Main Chat's completed reply. |
| `timeout_sec` | `number` | No | Max wait seconds when `wait_for_reply: true` (default `30`, clamped `1..120`). On timeout, the turn keeps running and returns `status: "in_progress"` + `timed_out: true`. |

### Checking Replies Later (`search_chat_history`)

`send_to_main_chat` returns `user_message_id` and `assistant_message_id`. To inspect the assistant's reply later without blocking, call:

```json
{
  "name": "search_chat_history",
  "arguments": {
    "message_id": "<assistant_message_id>"
  }
}
```

This returns the message's `text`, `is_streaming`, `reply_to_message_id`, `tool_chips`, and `mentions` even if it is still streaming or in a non-active chat session.

---

## `yui-room` Voice Gateway Integration (Conflict-Free with T683)

### What Works Automatically Out-of-the-Box

Because `yui-room`'s `mcp-servers.json` imports `claude-mcp.json` (`http://127.0.0.1:<port>/mcp`), both backends work as soon as Conductor runs this change:

- **`agy` CLI backend (T683 default)**: Receives Conductor's MCP `initialize.instructions` and external-client `tools/list` (with `send_to_main_chat` first and warnings on `start_worker` / `send_to_worker`).
- **`openai` (`qwen3.5-9b`) backend**: `send_to_main_chat`'s description contains `delegate` / `asynchronous background` (automatically tagged `[非同期委譲]` by `isAsyncDelegationTool`) and work-request keywords (`task`, `worker`, `project`).

### Recommended `yui-room` Follow-Up Updates (Apply After T683 Lands)

To avoid merge conflicts while T683 (`conductor/task-e065028f`) is in flight on `yui-room`, apply these focused updates in `yui-room` once T683 lands:

1. **`mcp-servers.json` (`mcpServers.conductor.priorityTools`)**:
   Put `"send_to_main_chat"` first and include `"search_chat_history"`, keeping direct worker tools lower-priority (or omitted from `priorityTools` when routing strictly through Main Chat):
   ```json
   "priorityTools": [
     "send_to_main_chat",
     "list_tasks",
     "get_task_detail",
     "search_chat_history",
     "list_projects",
     "list_inbox_items",
     "upsert_inbox_item"
   ]
   ```
   *(If `safety.autoApproveAll` is `false`, replace `"conductor:send_to_worker"` in `safety.alwaysApproveTools` with `"conductor:send_to_main_chat"`.)*

2. **`voice-gateway/toolSelector.ts`**:
   - Add `send_to_main_chat` to `ASYNC_DELEGATION_NAME_RE` so `agy` tool telemetry (`description: ''`) also records `asyncDelegated: true` in `session.recentDelegations`:
     ```ts
     const ASYNC_DELEGATION_NAME_RE =
       /(^|[_-])(send_to_main_chat|start_worker|send_to_worker|run_scheduled_job|dispatch|spawn|delegate|enqueue|background)([_-]|$)/i;
     ```
   - Add `'send_to_main_chat'` and `'search_chat_history'` to the first entry of `BILINGUAL_INTENT_HINTS`.
   - In `buildVoiceSystemPrompt`: instruct that Conductor work requests / follow-ups MUST call `mcp__conductor__send_to_main_chat` (passing `source: "ユイ"`) instead of calling `start_worker` / `send_to_worker` directly.

3. **`voice-gateway/agyClient.ts` (`buildAgyVoiceSystemInstruction`)**:
   Add one explicit routing bullet when `conductor` is in `availableMcpServerIds`:
   ```text
   - Conductor への作業依頼・続きの指示・調査依頼は、直接 `start_worker` や `send_to_worker` を呼ばず、原則 `conductor` の `send_to_main_chat`（`source: "ユイ"`）を使ってメインチャット経由で依頼してください（進捗確認のみなら `list_tasks` / `get_task_detail` / `search_chat_history` を使用可）。
   ```
