import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Laptop,
  Link2,
  Loader2,
  Network,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";
import { parseConductorConnectUri } from "../../shared/remote-access.js";
import {
  DEFAULT_TAILNET_PORT,
  LOCAL_TAILNET_NODE_ID,
  classifyTailnetHost,
  isWithinTailnetBoundary,
  type TailnetDiscoveredPeer,
  type TailnetEndpointScheme,
  type TailnetHostKind,
  type TailnetNodeHealthState,
  type TailnetNodeMutationResult,
  type TailnetNodeUpsertInput,
  type TailnetNodeView,
  type TailnetStateSnapshot,
  type TailnetSwitchResult,
} from "../../shared/tailnet.js";

export interface TailnetPanelProps {
  tailnet: TailnetStateSnapshot;
  locale: UiLocale;
  onSelectNode?: (nodeId: string) => Promise<TailnetSwitchResult | void> | void;
  onUpsertNode?: (input: TailnetNodeUpsertInput) => Promise<TailnetNodeMutationResult | void> | void;
  onRemoveNode?: (nodeId: string) => Promise<TailnetNodeMutationResult | void> | void;
  onCheckNodeHealth?: (nodeId: string) => Promise<unknown> | void;
  onCheckAllNodesHealth?: () => Promise<unknown> | void;
  onDiscoverPeers?: () => Promise<unknown> | void;
}

function getHostKindLabel(locale: UiLocale, kind: TailnetHostKind): string {
  switch (kind) {
    case "tailscale-ip":
      return t(locale, "tailnet.hostKindTailscaleIp");
    case "tailscale-ipv6":
      return t(locale, "tailnet.hostKindTailscaleIpv6");
    case "magicdns":
      return t(locale, "tailnet.hostKindMagicDns");
    case "lan":
      return t(locale, "tailnet.hostKindLan");
    case "loopback":
      return t(locale, "tailnet.hostKindLoopback");
    case "external":
      return t(locale, "tailnet.hostKindExternal");
  }
}

function getHealthBadge(locale: UiLocale, state: TailnetNodeHealthState): {
  label: string;
  dotClass: string;
  pillClass: string;
} {
  switch (state) {
    case "online":
      return {
        label: t(locale, "tailnet.onlineBadge"),
        dotClass: "bg-emerald-500",
        pillClass:
          "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
      };
    case "checking":
      return {
        label: t(locale, "tailnet.checkingBadge"),
        dotClass: "bg-indigo-500 animate-pulse",
        pillClass: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25",
      };
    case "auth_error":
      return {
        label: t(locale, "tailnet.authErrorBadge"),
        dotClass: "bg-amber-500",
        pillClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30",
      };
    case "offline":
      return {
        label: t(locale, "tailnet.offlineBadge"),
        dotClass: "bg-rose-500",
        pillClass: "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25",
      };
    default:
      return {
        label: t(locale, "tailnet.unknownBadge"),
        dotClass: "bg-zinc-400",
        pillClass: "bg-zinc-500/10 text-zinc-600 dark:text-zinc-400 border-zinc-500/20",
      };
  }
}

export const TailnetPanel: React.FC<TailnetPanelProps> = ({
  tailnet,
  locale,
  onSelectNode,
  onUpsertNode,
  onRemoveNode,
  onCheckNodeHealth,
  onCheckAllNodesHealth,
  onDiscoverPeers,
}) => {
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [uriDraft, setUriDraft] = useState("");
  const [labelDraft, setLabelDraft] = useState("");
  const [schemeDraft, setSchemeDraft] = useState<TailnetEndpointScheme>("http");
  const [hostDraft, setHostDraft] = useState("");
  const [portDraft, setPortDraft] = useState(String(DEFAULT_TAILNET_PORT));
  const [tokenDraft, setTokenDraft] = useState("");
  const [allowNonTailnetDraft, setAllowNonTailnetDraft] = useState(false);
  const [prefilledMeta, setPrefilledMeta] = useState<{
    tailscaleIp?: string | null;
    magicDnsName?: string | null;
    hostname?: string | null;
    os?: string | null;
  }>({});
  const [showToken, setShowToken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCheckingAll, setIsCheckingAll] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [switchingNodeId, setSwitchingNodeId] = useState<string | null>(null);
  const [checkingNodeIds, setCheckingNodeIds] = useState<Set<string>>(() => new Set());

  const draftHostKind = useMemo(() => {
    const trimmed = hostDraft.trim();
    if (!trimmed) return null;
    const cleaned = trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .replace(/:\d+$/, "");
    if (!cleaned) return null;
    return classifyTailnetHost(cleaned);
  }, [hostDraft]);

  const draftOutsideTailnet = draftHostKind !== null && !isWithinTailnetBoundary(draftHostKind);

  const resetForm = () => {
    setEditingNodeId(null);
    setUriDraft("");
    setLabelDraft("");
    setSchemeDraft("http");
    setHostDraft("");
    setPortDraft(String(DEFAULT_TAILNET_PORT));
    setTokenDraft("");
    setAllowNonTailnetDraft(false);
    setPrefilledMeta({});
    setShowToken(false);
    setFormError(null);
  };

  const handleImportUri = () => {
    setFormError(null);
    const parsed = parseConductorConnectUri(uriDraft);
    if (!parsed) {
      setFormError(t(locale, "tailnet.uriImportInvalid"));
      return;
    }
    try {
      const u = new URL(parsed.url);
      const scheme: TailnetEndpointScheme = u.protocol === "https:" ? "https" : "http";
      const cleanHost = u.hostname.replace(/^\[|\]$/g, "");
      const port = u.port || (scheme === "https" ? "443" : String(DEFAULT_TAILNET_PORT));
      setSchemeDraft(scheme);
      setHostDraft(cleanHost);
      setPortDraft(port);
      setTokenDraft(parsed.token);
      if (!labelDraft.trim()) {
        setLabelDraft(cleanHost.endsWith(".ts.net") ? cleanHost.split(".")[0] || cleanHost : cleanHost);
      }
      setUriDraft("");
    } catch {
      setFormError(t(locale, "tailnet.uriImportInvalid"));
    }
  };

  const handlePrefillFromPeer = (peer: TailnetDiscoveredPeer) => {
    setEditingNodeId(null);
    setFormError(null);
    const preferredHost = peer.dnsName || peer.tailscaleIp || peer.tailscaleIpv6 || "";
    setLabelDraft(peer.hostName || preferredHost);
    setSchemeDraft("http");
    setHostDraft(preferredHost);
    setPortDraft(String(DEFAULT_TAILNET_PORT));
    setAllowNonTailnetDraft(false);
    setPrefilledMeta({
      tailscaleIp: peer.tailscaleIp,
      magicDnsName: peer.dnsName,
      hostname: peer.hostName,
      os: peer.os,
    });
  };

  const handleStartEdit = (node: TailnetNodeView) => {
    setEditingNodeId(node.id);
    setFormError(null);
    setUriDraft("");
    setLabelDraft(node.label);
    setSchemeDraft(node.scheme);
    setHostDraft(node.host);
    setPortDraft(String(node.port));
    setTokenDraft("");
    setAllowNonTailnetDraft(node.allowNonTailnet);
    setPrefilledMeta({
      tailscaleIp: node.tailscaleIp,
      magicDnsName: node.magicDnsName,
      hostname: node.hostname,
      os: node.os,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpsertNode || isSubmitting) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const parsedPort = Number(portDraft.trim());
      const res = await onUpsertNode({
        ...(editingNodeId ? { id: editingNodeId } : {}),
        label: labelDraft.trim() || undefined,
        scheme: schemeDraft,
        host: hostDraft.trim(),
        port: Number.isFinite(parsedPort) ? parsedPort : DEFAULT_TAILNET_PORT,
        token: tokenDraft.trim() || undefined,
        allowNonTailnet: allowNonTailnetDraft,
        ...prefilledMeta,
      });
      if (res && typeof res === "object" && "ok" in res) {
        if (!res.ok) {
          setFormError(res.error || "Failed to save node");
          return;
        }
        const savedId = res.node?.id;
        resetForm();
        if (savedId && onCheckNodeHealth) {
          void handleCheckHealth(savedId);
        }
      } else {
        resetForm();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSelect = async (nodeId: string) => {
    if (!onSelectNode || switchingNodeId) return;
    setSwitchingNodeId(nodeId);
    try {
      await onSelectNode(nodeId);
    } finally {
      setSwitchingNodeId(null);
    }
  };

  const handleCheckHealth = async (nodeId: string) => {
    if (!onCheckNodeHealth) return;
    setCheckingNodeIds((prev) => new Set(prev).add(nodeId));
    try {
      await onCheckNodeHealth(nodeId);
    } finally {
      setCheckingNodeIds((prev) => {
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    }
  };

  const handleCheckAll = async () => {
    if (!onCheckAllNodesHealth || isCheckingAll) return;
    setIsCheckingAll(true);
    try {
      await onCheckAllNodesHealth();
    } finally {
      setIsCheckingAll(false);
    }
  };

  const handleDiscover = async () => {
    if (!onDiscoverPeers || isDiscovering) return;
    setIsDiscovering(true);
    try {
      await onDiscoverPeers();
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleDelete = async (node: TailnetNodeView) => {
    if (!onRemoveNode) return;
    if (editingNodeId === node.id) {
      resetForm();
    }
    await onRemoveNode(node.id);
  };

  const onlineCount = tailnet.nodes.filter((n) => n.health.state === "online").length;

  return (
    <div data-testid="tailnet-panel" className="space-y-5">
      {/* Section Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
            <Network className="w-3.5 h-3.5 text-indigo-500" />
            <span>{t(locale, "tailnet.title")}</span>
          </h3>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
            {t(locale, "tailnet.desc")}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="tailnet-discover-btn"
            disabled={isDiscovering}
            onClick={() => void handleDiscover()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-zinc-200/80 dark:border-zinc-700/80 cursor-pointer disabled:opacity-50"
          >
            {isDiscovering ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Radar className="w-3 h-3 text-indigo-500" />
            )}
            <span>
              {isDiscovering ? t(locale, "tailnet.discoveringBtn") : t(locale, "tailnet.discoverBtn")}
            </span>
          </button>

          {tailnet.nodes.length > 0 && (
            <button
              type="button"
              data-testid="tailnet-check-all-btn"
              disabled={isCheckingAll}
              onClick={() => void handleCheckAll()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-zinc-200/80 dark:border-zinc-700/80 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isCheckingAll ? "animate-spin" : ""}`} />
              <span>{t(locale, "tailnet.checkAllBtn")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Active Target Summary */}
      <div
        data-testid="tailnet-active-summary"
        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border ${
          tailnet.isRemote
            ? tailnet.connectionState === "auth_error" || tailnet.connectionState === "error"
              ? "border-amber-500/40 bg-amber-500/5"
              : "border-indigo-500/40 bg-indigo-500/5"
            : "border-emerald-500/35 bg-emerald-500/5"
        }`}
      >
        <div className="min-w-0 flex items-center gap-2.5">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              !tailnet.isRemote || tailnet.connectionState === "connected"
                ? "bg-emerald-500"
                : tailnet.connectionState === "connecting" ||
                    tailnet.connectionState === "reconnecting"
                  ? "bg-indigo-500 animate-pulse"
                  : "bg-amber-500"
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {t(locale, "tailnet.activeTargetLabel")}:
              </span>
              <span className="text-[12.5px] font-semibold truncate">
                {tailnet.isRemote ? tailnet.activeNodeLabel : t(locale, "tailnet.localNodeLabel")}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                  tailnet.isRemote
                    ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                {tailnet.isRemote ? t(locale, "tailnet.remoteBadge") : t(locale, "tailnet.localBadge")}
              </span>
            </div>
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
              {tailnet.isRemote
                ? tailnet.activeNodeUrl
                : [
                    tailnet.localHostname,
                    tailnet.localTailscaleIp,
                    tailnet.localMagicDnsName,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </div>
            {tailnet.connectionError && (
              <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                {tailnet.connectionError}
              </div>
            )}
          </div>
        </div>

        {tailnet.isRemote && (
          <button
            type="button"
            data-testid="tailnet-back-to-local-btn"
            onClick={() => void handleSelect(LOCAL_TAILNET_NODE_ID)}
            disabled={switchingNodeId !== null}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 hover:border-emerald-500/60 text-zinc-800 dark:text-zinc-200 cursor-pointer shrink-0 disabled:opacity-50"
          >
            {t(locale, "tailnet.switchToLocalBtn")}
          </button>
        )}
      </div>

      {/* Target Devices List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-semibold text-zinc-700 dark:text-zinc-200">
            {t(locale, "tailnet.registeredNodesTitle")}
          </span>
          {tailnet.nodes.length > 0 && (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {onlineCount}/{tailnet.nodes.length} {t(locale, "tailnet.onlineBadge")}
            </span>
          )}
        </div>

        {/* Local Node Card */}
        <div
          data-testid="tailnet-node-card-local"
          className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
            !tailnet.isRemote
              ? "border-emerald-500/45 bg-emerald-500/5"
              : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/40"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Laptop className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[12.5px] font-semibold">
                  {t(locale, "tailnet.localNodeLabel")}
                </span>
                <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                  {tailnet.localHostname}
                </span>
              </div>
              <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                {tailnet.localMagicDnsName || tailnet.localTailscaleIp || "127.0.0.1"}
              </div>
            </div>
          </div>

          {!tailnet.isRemote ? (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3 h-3" />
              <span>{t(locale, "tailnet.connectedBadge")}</span>
            </span>
          ) : (
            <button
              type="button"
              data-testid="tailnet-connect-local-btn"
              onClick={() => void handleSelect(LOCAL_TAILNET_NODE_ID)}
              disabled={switchingNodeId !== null}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 cursor-pointer shrink-0 disabled:opacity-50"
            >
              {t(locale, "tailnet.connectBtn")}
            </button>
          )}
        </div>

        {/* Registered Remote Nodes */}
        {tailnet.nodes.length === 0 ? (
          <div
            data-testid="tailnet-empty-nodes"
            className="px-3.5 py-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-[11.5px] text-zinc-500 dark:text-zinc-400 text-center"
          >
            {t(locale, "tailnet.noNodesHint")}
          </div>
        ) : (
          <div className="space-y-2">
            {tailnet.nodes.map((node) => {
              const isActive = tailnet.activeNodeId === node.id;
              const badge = getHealthBadge(locale, node.health.state);
              const isNodeChecking =
                checkingNodeIds.has(node.id) || node.health.state === "checking";
              const isNodeSwitching = switchingNodeId === node.id;

              return (
                <div
                  key={node.id}
                  data-testid={`tailnet-node-card-${node.id}`}
                  className={`p-3 rounded-xl border transition-colors ${
                    isActive
                      ? "border-indigo-500/50 bg-indigo-500/5"
                      : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="w-7 h-7 mt-0.5 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                        <Server className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[12.5px] font-semibold truncate">
                            {node.label}
                          </span>
                          <span
                            data-testid={`tailnet-node-status-${node.id}`}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${badge.pillClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                            <span>{badge.label}</span>
                            {node.health.latencyMs !== null && node.health.state === "online" && (
                              <span className="tabular-nums opacity-80">
                                · {t(locale, "tailnet.latencyMs", { ms: node.health.latencyMs })}
                              </span>
                            )}
                          </span>
                          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                            {getHostKindLabel(locale, node.hostKind)}
                          </span>
                        </div>

                        <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-400 truncate">
                          {node.baseUrl}
                          {node.hostname && node.hostname !== node.label ? ` · ${node.hostname}` : ""}
                        </div>

                        <div className="flex items-center gap-2 text-[10.5px] text-zinc-500 dark:text-zinc-400 flex-wrap">
                          {node.hasToken && (
                            <span className="font-mono">
                              {t(locale, "tailnet.tokenConfigured")}: {node.tokenMasked}
                            </span>
                          )}
                          {node.tailscaleIp && node.tailscaleIp !== node.host && (
                            <span className="font-mono">IP: {node.tailscaleIp}</span>
                          )}
                          {node.magicDnsName && node.magicDnsName !== node.host && (
                            <span className="font-mono truncate">DNS: {node.magicDnsName}</span>
                          )}
                        </div>

                        {node.health.error && (
                          <div className="text-[10.5px] text-rose-600 dark:text-rose-400 break-words">
                            {node.health.error}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isActive ? (
                        <span
                          data-testid={`tailnet-node-active-badge-${node.id}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                        >
                          <Check className="w-3 h-3" />
                          <span>{t(locale, "tailnet.connectedBadge")}</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`tailnet-connect-btn-${node.id}`}
                          disabled={switchingNodeId !== null}
                          onClick={() => void handleSelect(node.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer disabled:opacity-50"
                        >
                          {isNodeSwitching && <Loader2 className="w-3 h-3 animate-spin" />}
                          <span>{t(locale, "tailnet.connectBtn")}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid={`tailnet-health-btn-${node.id}`}
                        disabled={isNodeChecking}
                        onClick={() => void handleCheckHealth(node.id)}
                        title={t(locale, "tailnet.checkHealthBtn")}
                        aria-label={t(locale, "tailnet.checkHealthBtn")}
                        className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-600 dark:text-zinc-300 cursor-pointer disabled:opacity-50"
                      >
                        {isNodeChecking ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                        ) : (
                          <Activity className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        data-testid={`tailnet-edit-btn-${node.id}`}
                        onClick={() => handleStartEdit(node)}
                        title={t(locale, "tailnet.editBtn")}
                        aria-label={t(locale, "tailnet.editBtn")}
                        className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        data-testid={`tailnet-delete-btn-${node.id}`}
                        onClick={() => void handleDelete(node)}
                        title={t(locale, "tailnet.deleteBtn")}
                        aria-label={t(locale, "tailnet.deleteBtn")}
                        className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-rose-500/60 text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tailnet Peer Discovery */}
      <div
        data-testid="tailnet-discovery-section"
        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/40 p-3.5 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold">
            <Radar className="w-3.5 h-3.5 text-indigo-500" />
            <span>{t(locale, "tailnet.discoveredPeersTitle")}</span>
            {tailnet.discoveredPeers.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 tabular-nums">
                {t(locale, "tailnet.discoveredPeersCount", {
                  count: tailnet.discoveredPeers.length,
                })}
              </span>
            )}
          </div>
        </div>

        {tailnet.discoveredPeers.length === 0 ? (
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {t(locale, "tailnet.discoveredPeersEmpty")}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {tailnet.discoveredPeers.map((peer) => (
              <div
                key={peer.id}
                data-testid={`tailnet-peer-card-${peer.id}`}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {peer.online ? (
                      <Wifi className="w-3 h-3 text-emerald-500 shrink-0" />
                    ) : (
                      <WifiOff className="w-3 h-3 text-zinc-400 shrink-0" />
                    )}
                    <span className="text-[11.5px] font-semibold truncate">{peer.hostName}</span>
                    {peer.os && (
                      <span className="text-[9.5px] px-1 py-0.2 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
                        {peer.os}
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                    {peer.dnsName || peer.tailscaleIp || peer.tailscaleIpv6}
                  </div>
                </div>

                {peer.alreadyRegistered ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shrink-0">
                    {t(locale, "tailnet.peerAlreadyRegistered")}
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid={`tailnet-peer-prefill-${peer.id}`}
                    onClick={() => handlePrefillFromPeer(peer)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t(locale, "tailnet.peerPrefillBtn")}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add / Edit Node Form */}
      <form
        data-testid="tailnet-node-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3.5 space-y-3"
      >
        <div className="flex items-center justify-between">
          <div className="text-[12px] font-semibold flex items-center gap-1.5">
            {editingNodeId ? (
              <Pencil className="w-3.5 h-3.5 text-indigo-500" />
            ) : (
              <Plus className="w-3.5 h-3.5 text-indigo-500" />
            )}
            <span>
              {editingNodeId ? t(locale, "tailnet.formEditTitle") : t(locale, "tailnet.formAddTitle")}
            </span>
          </div>
          {editingNodeId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>{t(locale, "tailnet.cancelBtn")}</span>
            </button>
          )}
        </div>

        {/* One-Paste Connect URI Import */}
        {!editingNodeId && (
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 flex items-center gap-1">
              <Link2 className="w-3 h-3" />
              <span>{t(locale, "tailnet.uriImportLabel")}</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="tailnet-uri-import-input"
                value={uriDraft}
                onChange={(e) => setUriDraft(e.target.value)}
                placeholder={t(locale, "tailnet.uriImportPlaceholder")}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-[11.5px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                data-testid="tailnet-uri-import-btn"
                onClick={handleImportUri}
                disabled={!uriDraft.trim()}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {t(locale, "tailnet.uriImportBtn")}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Label */}
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {t(locale, "tailnet.labelField")}
            </label>
            <input
              type="text"
              data-testid="tailnet-label-input"
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              placeholder={t(locale, "tailnet.labelPlaceholder")}
              className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
            />
          </div>

          {/* Scheme + Port */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "tailnet.schemeField")}
              </label>
              <select
                data-testid="tailnet-scheme-select"
                value={schemeDraft}
                onChange={(e) => setSchemeDraft(e.target.value === "https" ? "https" : "http")}
                className="w-full px-2 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
              >
                <option value="http">http://</option>
                <option value="https">https://</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "tailnet.portField")}
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                data-testid="tailnet-port-input"
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Host */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {t(locale, "tailnet.hostField")}
            </label>
            {draftHostKind && (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                  draftOutsideTailnet
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                {getHostKindLabel(locale, draftHostKind)}
              </span>
            )}
          </div>
          <input
            type="text"
            data-testid="tailnet-host-input"
            value={hostDraft}
            onChange={(e) => setHostDraft(e.target.value)}
            placeholder={t(locale, "tailnet.hostPlaceholder")}
            className="w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
          />
        </div>

        {/* Bearer Token */}
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "tailnet.tokenField")}
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type={showToken ? "text" : "password"}
              data-testid="tailnet-token-input"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder={t(locale, "tailnet.tokenPlaceholder")}
              autoComplete="off"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              aria-label={
                showToken ? t(locale, "remote.hideTokenAria") : t(locale, "remote.showTokenAria")
              }
              className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 cursor-pointer shrink-0"
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          {editingNodeId && (
            <p className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
              {t(locale, "tailnet.tokenKeepHint")}
            </p>
          )}
        </div>

        {/* Tailnet boundary warning & explicit opt-in when external host is entered */}
        {draftOutsideTailnet && (
          <div
            data-testid="tailnet-boundary-warning"
            className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 space-y-2"
          >
            <div className="flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-200">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{t(locale, "tailnet.outsideBoundaryWarning")}</span>
            </div>
            <label className="flex items-center gap-2 text-[11px] font-medium text-amber-900 dark:text-amber-100 cursor-pointer">
              <input
                type="checkbox"
                data-testid="tailnet-allow-external-checkbox"
                checked={allowNonTailnetDraft}
                onChange={(e) => setAllowNonTailnetDraft(e.target.checked)}
                className="rounded border-amber-500/60"
              />
              <span>{t(locale, "tailnet.allowNonTailnetLabel")}</span>
            </label>
          </div>
        )}

        {formError && (
          <div
            data-testid="tailnet-form-error"
            className="flex items-start gap-1.5 px-2.5 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{formError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {editingNodeId && (
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              {t(locale, "tailnet.cancelBtn")}
            </button>
          )}
          <button
            type="submit"
            data-testid="tailnet-submit-btn"
            disabled={isSubmitting || !hostDraft.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer disabled:opacity-50"
          >
            {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {editingNodeId
                ? t(locale, "tailnet.updateBtn")
                : t(locale, "tailnet.saveAndCheckBtn")}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
