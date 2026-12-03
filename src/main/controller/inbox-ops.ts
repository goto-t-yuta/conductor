import type {
  AgentProvider,
  AgentTask,
  InboxFilterCriteria,
  InboxItem,
  InboxItemPriority,
  InboxItemStatus,
  Project,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UpsertInboxItemResult,
} from "../../shared/types.js";
import {
  applyUpsertInboxItem,
  filterInboxItems,
  isSafeInboxExternalUrl,
  isValidInboxPriority,
  isValidInboxStatus,
  normalizeDueAt,
  normalizeTags,
  sortInboxItems,
  summarizeInboxItems,
} from "../../shared/inbox.js";
import type { MCPToolResult } from "../local-mcp-server.js";
import { asString } from "./prompt-helpers.js";

export interface InboxMcpContext {
  getProjects: () => readonly Project[];
  findProject: (query: string) => Project | null;
  getInboxItems: () => readonly InboxItem[];
  upsertInboxItem: (input: UpsertInboxItemInput) => UpsertInboxItemResult;
  listInboxItems: (filter?: InboxFilterCriteria) => InboxItem[];
  updateInboxItem: (itemIdOrSourceKey: string, patch: UpdateInboxItemPatch) => UpsertInboxItemResult;
  deleteInboxItem: (itemIdOrSourceKey: string) => { ok: boolean; error?: string };
  onJobItemUpserted: (scheduledJobId: string) => void;
}

export function listInboxItemsOp(
  items: readonly InboxItem[],
  filter?: InboxFilterCriteria,
): InboxItem[] {
  if (!filter) return sortInboxItems(items);
  return filterInboxItems(items, filter);
}

export function upsertInboxItemOp(
  items: readonly InboxItem[],
  input: UpsertInboxItemInput,
  options: { nowIso: string; generateId: () => string },
): { result: UpsertInboxItemResult; nextItems: InboxItem[]; mutated: boolean } {
  const sourceKey = input.sourceKey?.trim() ?? "";
  const source = input.source?.trim() ?? "";
  const title = input.title?.trim() ?? "";
  if (!sourceKey) {
    return {
      result: { ok: false, created: false, updated: false, error: "sourceKey is required" },
      nextItems: [...items],
      mutated: false,
    };
  }
  if (!source) {
    return {
      result: { ok: false, created: false, updated: false, error: "source is required" },
      nextItems: [...items],
      mutated: false,
    };
  }
  if (!title) {
    return {
      result: { ok: false, created: false, updated: false, error: "title is required" },
      nextItems: [...items],
      mutated: false,
    };
  }

  const res = applyUpsertInboxItem(items, input, {
    nowIso: options.nowIso,
    generateId: options.generateId,
  });
  return {
    result: {
      ok: true,
      created: res.created,
      updated: res.updated,
      item: res.item,
    },
    nextItems: res.items,
    mutated: true,
  };
}

export function updateInboxItemOp(
  items: readonly InboxItem[],
  itemIdOrSourceKey: string,
  patch: UpdateInboxItemPatch,
  nowIso: string,
): { result: UpsertInboxItemResult; nextItems: InboxItem[]; mutated: boolean } {
  const ref = itemIdOrSourceKey.trim();
  const idx = items.findIndex((it) => it.id === ref || it.sourceKey === ref);
  if (idx < 0) {
    return {
      result: { ok: false, created: false, updated: false, error: "Inbox item not found" },
      nextItems: [...items],
      mutated: false,
    };
  }
  const existing = items[idx]!;
  const nextUrl =
    patch.sourceUrl !== undefined
      ? patch.sourceUrl && isSafeInboxExternalUrl(patch.sourceUrl)
        ? patch.sourceUrl.trim()
        : null
      : existing.sourceUrl ?? null;

  const updated: InboxItem = {
    ...existing,
    ...(patch.title !== undefined && patch.title.trim()
      ? { title: patch.title.trim().slice(0, 240) }
      : {}),
    ...(patch.summary !== undefined ? { summary: patch.summary.trim().slice(0, 4000) } : {}),
    ...(patch.source !== undefined && patch.source.trim()
      ? { source: patch.source.trim().slice(0, 60) }
      : {}),
    ...(patch.priority && isValidInboxPriority(patch.priority) ? { priority: patch.priority } : {}),
    ...(patch.status && isValidInboxStatus(patch.status) ? { status: patch.status } : {}),
    ...(patch.sender !== undefined ? { sender: patch.sender?.trim().slice(0, 120) || null } : {}),
    ...(patch.channel !== undefined
      ? { channel: patch.channel?.trim().slice(0, 120) || null }
      : {}),
    ...(patch.dueAt !== undefined ? { dueAt: normalizeDueAt(patch.dueAt) } : {}),
    sourceUrl: nextUrl,
    ...(patch.suggestedPrompt !== undefined
      ? { suggestedPrompt: patch.suggestedPrompt?.trim().slice(0, 6000) || null }
      : {}),
    ...(patch.suggestedProjectId !== undefined
      ? { suggestedProjectId: patch.suggestedProjectId?.trim() || null }
      : {}),
    ...(patch.suggestedProjectName !== undefined
      ? { suggestedProjectName: patch.suggestedProjectName?.trim().slice(0, 120) || null }
      : {}),
    ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
    ...(patch.relatedTaskId !== undefined
      ? { relatedTaskId: patch.relatedTaskId?.trim() || null }
      : {}),
    updatedAt: nowIso,
  };

  const next = [...items];
  next[idx] = updated;
  return {
    result: { ok: true, created: false, updated: true, item: updated },
    nextItems: sortInboxItems(next),
    mutated: true,
  };
}

export function deleteInboxItemOp(
  items: readonly InboxItem[],
  itemIdOrSourceKey: string,
): { result: { ok: boolean; error?: string }; nextItems: InboxItem[]; mutated: boolean } {
  const ref = itemIdOrSourceKey.trim();
  const nextItems = items.filter((it) => it.id !== ref && it.sourceKey !== ref);
  if (nextItems.length === items.length) {
    return {
      result: { ok: false, error: "Inbox item not found" },
      nextItems: [...items],
      mutated: false,
    };
  }
  return {
    result: { ok: true },
    nextItems,
    mutated: true,
  };
}

export function resolveInboxItemProject(
  item: InboxItem,
  projects: readonly Project[],
  findProject: (query: string) => Project | null,
  explicitProjectId?: string | null,
): Project | null {
  if (explicitProjectId) {
    return projects.find((p) => p.id === explicitProjectId) ?? null;
  }
  if (explicitProjectId === undefined) {
    let project: Project | null = null;
    if (item.suggestedProjectId) {
      project = projects.find((p) => p.id === item.suggestedProjectId) ?? null;
    }
    if (!project && item.suggestedProjectName) {
      project = findProject(item.suggestedProjectName);
    }
    return project;
  }
  return null;
}

export function buildInboxQueuedTask(params: {
  id: string;
  taskNumber: number;
  item: InboxItem;
  project: Project | null;
  prompt: string;
  nowIso: string;
}): AgentTask {
  return {
    id: params.id,
    taskNumber: params.taskNumber,
    title: params.item.title,
    summary: params.item.summary,
    projectId: params.project?.id ?? null,
    projectName: params.project?.name ?? "General",
    projectPath: params.project?.path ?? null,
    status: "queued",
    workerPrompt: params.prompt,
    lastWorkerPrompt: params.prompt,
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: params.item.sourceUrl ?? null,
    latestOutput: "",
    activities: [],
    createdAt: params.nowIso,
    updatedAt: params.nowIso,
  };
}

export function buildInboxRunningTask(params: {
  id: string;
  taskNumber: number;
  item: InboxItem;
  project: Project | null;
  targetProjectName: string;
  provider: AgentProvider;
  providerLabel: string;
  model: string | null;
  effort: string | null;
  prompt: string;
  nowIso: string;
}): AgentTask {
  return {
    id: params.id,
    taskNumber: params.taskNumber,
    title: params.item.title,
    summary: params.item.summary,
    projectId: params.project?.id ?? null,
    projectName: params.targetProjectName,
    projectPath: params.project?.path ?? null,
    status: "running",
    provider: params.provider,
    autoResumeOnStartup: false,
    workerPrompt: params.prompt,
    lastWorkerPrompt: params.prompt,
    workerModel: params.model,
    workerEffort: params.effort,
    currentStep: `${params.providerLabel} ワーカー起動中...`,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: params.item.sourceUrl ?? null,
    latestOutput: "",
    activities: [],
    createdAt: params.nowIso,
    updatedAt: params.nowIso,
  };
}

export function handleInboxMcpToolCallOp(
  name: string,
  args: Record<string, unknown>,
  contextJobId: string | null,
  ctx: InboxMcpContext,
): MCPToolResult {
  switch (name) {
    case "upsert_inbox_item": {
      const sourceKey = asString(args.source_key)?.trim() ?? "";
      const source = asString(args.source)?.trim() ?? "";
      const title = asString(args.title)?.trim() ?? "";
      if (!sourceKey || !source || !title) {
        return {
          text: JSON.stringify({
            ok: false,
            error: "`source_key`, `source`, and `title` are required for upsert_inbox_item.",
          }),
          isError: true,
        };
      }
      const rawPriority = asString(args.priority);
      const rawStatus = asString(args.status);
      const suggestedProjRef = asString(args.suggested_project)?.trim() || null;
      const projects = ctx.getProjects();
      const matchedProj = suggestedProjRef
        ? projects.find((p) => p.id === suggestedProjRef) ?? ctx.findProject(suggestedProjRef)
        : null;
      const scheduledJobId = asString(args.scheduled_job_id)?.trim() || contextJobId || undefined;
      const tags = Array.isArray(args.tags)
        ? args.tags.filter((t): t is string => typeof t === "string")
        : undefined;

      const result = ctx.upsertInboxItem({
        sourceKey,
        source,
        title,
        ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
        ...(rawPriority && isValidInboxPriority(rawPriority) ? { priority: rawPriority } : {}),
        ...(rawStatus && isValidInboxStatus(rawStatus) ? { status: rawStatus } : {}),
        ...(args.reopen === true ? { reopen: true } : {}),
        ...(args.sender !== undefined ? { sender: asString(args.sender) } : {}),
        ...(args.channel !== undefined ? { channel: asString(args.channel) } : {}),
        ...(args.due_at !== undefined ? { dueAt: asString(args.due_at) } : {}),
        ...(args.source_url !== undefined ? { sourceUrl: asString(args.source_url) } : {}),
        ...(args.suggested_prompt !== undefined
          ? { suggestedPrompt: asString(args.suggested_prompt) }
          : {}),
        ...(suggestedProjRef !== null
          ? {
              suggestedProjectId: matchedProj?.id ?? null,
              suggestedProjectName: matchedProj?.name ?? suggestedProjRef,
            }
          : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(args.related_task_id !== undefined
          ? { relatedTaskId: asString(args.related_task_id) }
          : {}),
        ...(scheduledJobId ? { scheduledJobId } : {}),
      });

      if (result.ok && scheduledJobId) {
        ctx.onJobItemUpserted(scheduledJobId);
      }

      return {
        text: JSON.stringify(result, null, 2),
        isError: !result.ok,
      };
    }

    case "list_inbox_items": {
      const rawStatus = asString(args.status);
      const status: InboxItemStatus | "all" =
        rawStatus === "all"
          ? "all"
          : rawStatus && isValidInboxStatus(rawStatus)
            ? rawStatus
            : "open";
      const rawPriority = asString(args.priority);
      const priority: InboxItemPriority | "all" =
        rawPriority && isValidInboxPriority(rawPriority) ? rawPriority : "all";
      const source = asString(args.source) ?? "all";
      const query = asString(args.query) ?? "";
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(200, Math.floor(args.limit)))
          : 50;

      const filtered = ctx.listInboxItems({ status, priority, source, query });
      const summary = summarizeInboxItems(ctx.getInboxItems());
      return {
        text: JSON.stringify(
          {
            ok: true,
            summary,
            matched: filtered.length,
            items: filtered.slice(0, limit),
          },
          null,
          2,
        ),
      };
    }

    case "update_inbox_item": {
      const itemRef = asString(args.item_id)?.trim() ?? "";
      if (!itemRef) {
        return {
          text: JSON.stringify({ ok: false, error: "Missing `item_id`." }),
          isError: true,
        };
      }
      const patch: UpdateInboxItemPatch = {};
      if (typeof args.title === "string") patch.title = args.title;
      if (typeof args.summary === "string") patch.summary = args.summary;
      if (typeof args.source === "string") patch.source = args.source;
      const rawPriority = asString(args.priority);
      if (rawPriority && isValidInboxPriority(rawPriority)) patch.priority = rawPriority;
      const rawStatus = asString(args.status);
      if (rawStatus && isValidInboxStatus(rawStatus)) patch.status = rawStatus;
      if (args.sender !== undefined) patch.sender = asString(args.sender);
      if (args.channel !== undefined) patch.channel = asString(args.channel);
      if (args.due_at !== undefined) patch.dueAt = asString(args.due_at);
      if (args.source_url !== undefined) patch.sourceUrl = asString(args.source_url);
      if (args.suggested_prompt !== undefined) {
        patch.suggestedPrompt = asString(args.suggested_prompt);
      }
      if (args.suggested_project !== undefined) {
        const ref = asString(args.suggested_project)?.trim() || null;
        const projects = ctx.getProjects();
        const matched = ref ? projects.find((p) => p.id === ref) ?? ctx.findProject(ref) : null;
        patch.suggestedProjectId = matched?.id ?? null;
        patch.suggestedProjectName = matched?.name ?? ref;
      }
      if (args.related_task_id !== undefined) {
        patch.relatedTaskId = asString(args.related_task_id);
      }
      if (Array.isArray(args.tags)) {
        patch.tags = args.tags.filter((t): t is string => typeof t === "string");
      }
      const result = ctx.updateInboxItem(itemRef, patch);
      return {
        text: JSON.stringify(result, null, 2),
        isError: !result.ok,
      };
    }

    case "delete_inbox_item": {
      const itemRef = asString(args.item_id)?.trim() ?? "";
      if (!itemRef) {
        return {
          text: JSON.stringify({ ok: false, error: "Missing `item_id`." }),
          isError: true,
        };
      }
      const result = ctx.deleteInboxItem(itemRef);
      return {
        text: JSON.stringify(result, null, 2),
        isError: !result.ok,
      };
    }

    default:
      return { text: `Unknown inbox MCP tool: ${name}`, isError: true };
  }
}
