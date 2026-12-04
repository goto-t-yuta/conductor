import { execFile, execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

export interface TailscaleNetworkInfo {
  tailscaleIp: string | null;
  magicDnsName: string | null;
  lanIp: string | null;
}

export interface DiscoveredTailnetPeerRaw {
  id: string;
  hostName: string;
  dnsName: string | null;
  tailscaleIp: string | null;
  tailscaleIpv6: string | null;
  os: string | null;
  online: boolean;
  active: boolean;
  relay: string | null;
}

export interface RemoteAccessUrls {
  url: string | null;
  tailscaleUrl: string | null;
  magicDnsUrl: string | null;
  lanUrl: string | null;
}

/**
 * Checks whether an IPv4 address lies within Tailscale's CGNAT range (100.64.0.0/10),
 * i.e. 100.64.0.0 through 100.127.255.255.
 */
export function isTailscaleIpv4(ip: string): boolean {
  const trimmed = ip.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function isIpv4Family(family: string | number): boolean {
  return family === "IPv4" || family === 4;
}

export function detectTailscaleIpv4FromInterfaces(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string | null {
  const candidates: Array<{ name: string; address: string; priority: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    const priority =
      lowerName.includes("tailscale") ? 0 : lowerName.startsWith("utun") ? 1 : 2;
    for (const info of entries) {
      if (info.internal || !isIpv4Family(info.family)) continue;
      if (isTailscaleIpv4(info.address)) {
        candidates.push({ name, address: info.address, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? null;
}

export function detectLanIpv4FromInterfaces(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string | null {
  const candidates: Array<{ address: string; priority: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Prioritize primary Wi-Fi / Ethernet adapters across macOS (en0/en*), Windows (Wi-Fi/Ethernet), and Linux (eth*/wlan*/enp*/wlp*)
    const isVirtual =
      lowerName.includes("vethernet") ||
      lowerName.includes("docker") ||
      lowerName.includes("wsl") ||
      lowerName.includes("hyper-v") ||
      lowerName.includes("virtualbox") ||
      lowerName.includes("vmware") ||
      lowerName.startsWith("br-");
    const priority = isVirtual
      ? 4
      : lowerName === "en0" ||
          lowerName === "wi-fi" ||
          lowerName === "wifi" ||
          lowerName === "ethernet"
        ? 0
        : lowerName.startsWith("en") ||
            lowerName.startsWith("eth") ||
            lowerName.startsWith("wlan") ||
            lowerName.startsWith("wl") ||
            lowerName.includes("wi-fi") ||
            lowerName.includes("ethernet")
          ? 1
          : 2;
    for (const info of entries) {
      if (info.internal || !isIpv4Family(info.family)) continue;
      if (!isTailscaleIpv4(info.address)) {
        candidates.push({ address: info.address, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? null;
}

function getTailscaleCliCandidates(): string[] {
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData =
      process.env.LOCALAPPDATA?.trim() ||
      path.win32.join(process.env.USERPROFILE?.trim() || os.homedir(), "AppData", "Local");
    return [
      "tailscale.exe",
      "tailscale",
      path.win32.join(programFiles, "Tailscale", "tailscale.exe"),
      path.win32.join(programFilesX86, "Tailscale", "tailscale.exe"),
      path.win32.join(localAppData, "Tailscale", "tailscale.exe"),
    ];
  }
  return [
    "tailscale",
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  ];
}

function defaultRunTailscaleCli(args: string[]): string | null {
  const candidates = getTailscaleCliCandidates();
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, args, {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (typeof out === "string" && out.trim()) {
        return out.trim();
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function defaultRunTailscaleCliAsync(args: string[]): Promise<string | null> {
  const candidates = getTailscaleCliCandidates();
  for (const bin of candidates) {
    const out = await new Promise<string | null>((resolve) => {
      try {
        execFile(
          bin,
          args,
          {
            encoding: "utf8",
            timeout: 1500,
            windowsHide: true,
          },
          (err, stdout) => {
            if (err) {
              resolve(null);
              return;
            }
            resolve(typeof stdout === "string" && stdout.trim() ? stdout.trim() : null);
          },
        );
      } catch {
        resolve(null);
      }
    });
    if (out) {
      return out;
    }
  }
  return null;
}

function applyTailscaleStatusJson(
  statusRaw: string | null,
  currentTailscaleIp: string | null,
): {
  tailscaleIp: string | null;
  magicDnsName: string | null;
  tailscaleExplicitlyDisconnected: boolean;
} {
  let tailscaleIp = currentTailscaleIp;
  let magicDnsName: string | null = null;
  let tailscaleExplicitlyDisconnected = false;

  if (statusRaw) {
    try {
      const parsed = JSON.parse(statusRaw) as {
        BackendState?: unknown;
        TailscaleIPs?: unknown;
        Self?: { DNSName?: unknown; TailscaleIPs?: unknown };
      };
      const backendState =
        typeof parsed.BackendState === "string" ? parsed.BackendState.trim() : "";
      if (backendState && backendState.toLowerCase() !== "running") {
        // Tailscale daemon is installed but stopped / logged out — avoid returning stale data
        tailscaleExplicitlyDisconnected = true;
        tailscaleIp = null;
        magicDnsName = null;
      } else {
        const dnsRaw = typeof parsed.Self?.DNSName === "string" ? parsed.Self.DNSName.trim() : "";
        const cleanedDns = dnsRaw.replace(/\.+$/, "");
        if (cleanedDns && cleanedDns.includes(".")) {
          magicDnsName = cleanedDns;
        }
        if (!tailscaleIp) {
          const ipList = [
            ...(Array.isArray(parsed.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : []),
            ...(Array.isArray(parsed.TailscaleIPs) ? parsed.TailscaleIPs : []),
          ];
          for (const candidate of ipList) {
            if (typeof candidate === "string" && isTailscaleIpv4(candidate)) {
              tailscaleIp = candidate.trim();
              break;
            }
          }
        }
      }
    } catch {
      // ignore malformed CLI output
    }
  }

  return { tailscaleIp, magicDnsName, tailscaleExplicitlyDisconnected };
}

function parseTailscaleIpv4Output(ipOut: string | null): string | null {
  if (!ipOut) return null;
  for (const line of ipOut.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (isTailscaleIpv4(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

export function detectTailscaleNetwork(options?: {
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  runTailscale?: (args: string[]) => string | null;
}): TailscaleNetworkInfo {
  const interfaces = options?.interfaces ?? os.networkInterfaces();
  const rawRunTailscale = options?.runTailscale ?? defaultRunTailscaleCli;
  const safeRunTailscale = (args: string[]): string | null => {
    try {
      const out = rawRunTailscale(args);
      return typeof out === "string" && out.trim() ? out.trim() : null;
    } catch {
      return null;
    }
  };

  const ifaceTailscaleIp = detectTailscaleIpv4FromInterfaces(interfaces);
  const lanIp = detectLanIpv4FromInterfaces(interfaces);

  const statusRaw = safeRunTailscale(["status", "--json"]);
  let { tailscaleIp, magicDnsName, tailscaleExplicitlyDisconnected } = applyTailscaleStatusJson(
    statusRaw,
    ifaceTailscaleIp,
  );

  if (!tailscaleIp && !tailscaleExplicitlyDisconnected) {
    tailscaleIp = parseTailscaleIpv4Output(safeRunTailscale(["ip", "-4"]));
  }

  return { tailscaleIp, magicDnsName, lanIp };
}

export async function detectTailscaleNetworkAsync(options?: {
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  runTailscaleAsync?: (args: string[]) => Promise<string | null>;
}): Promise<TailscaleNetworkInfo> {
  const interfaces = options?.interfaces ?? os.networkInterfaces();
  const rawRunTailscaleAsync = options?.runTailscaleAsync ?? defaultRunTailscaleCliAsync;
  const safeRunTailscaleAsync = async (args: string[]): Promise<string | null> => {
    try {
      const out = await rawRunTailscaleAsync(args);
      return typeof out === "string" && out.trim() ? out.trim() : null;
    } catch {
      return null;
    }
  };

  const ifaceTailscaleIp = detectTailscaleIpv4FromInterfaces(interfaces);
  const lanIp = detectLanIpv4FromInterfaces(interfaces);

  const statusRaw = await safeRunTailscaleAsync(["status", "--json"]);
  let { tailscaleIp, magicDnsName, tailscaleExplicitlyDisconnected } = applyTailscaleStatusJson(
    statusRaw,
    ifaceTailscaleIp,
  );

  if (!tailscaleIp && !tailscaleExplicitlyDisconnected) {
    tailscaleIp = parseTailscaleIpv4Output(await safeRunTailscaleAsync(["ip", "-4"]));
  }

  return { tailscaleIp, magicDnsName, lanIp };
}

function parseTailnetPeersStatusJson(statusRaw: string | null): DiscoveredTailnetPeerRaw[] {
  if (!statusRaw) return [];

  try {
    const parsed = JSON.parse(statusRaw) as {
      BackendState?: unknown;
      Self?: { ID?: unknown; PublicKey?: unknown; TailscaleIPs?: unknown };
      Peer?: Record<string, Record<string, unknown>>;
    };
    const backendState =
      typeof parsed.BackendState === "string" ? parsed.BackendState.trim() : "";
    if (backendState && backendState.toLowerCase() !== "running") {
      return [];
    }
    const peerMap = parsed.Peer;
    if (!peerMap || typeof peerMap !== "object" || Array.isArray(peerMap)) {
      return [];
    }

    const selfId = typeof parsed.Self?.ID === "string" ? parsed.Self.ID.trim() : "";
    const selfIps = new Set(
      (Array.isArray(parsed.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : [])
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim()),
    );

    const peers: DiscoveredTailnetPeerRaw[] = [];
    for (const [peerKey, rec] of Object.entries(peerMap)) {
      if (!rec || typeof rec !== "object") continue;
      const peerId =
        typeof rec.ID === "string" && rec.ID.trim() ? rec.ID.trim() : peerKey.trim();
      if (!peerId || (selfId && peerId === selfId)) continue;

      const ips = Array.isArray(rec.TailscaleIPs)
        ? rec.TailscaleIPs.filter((v): v is string => typeof v === "string").map((v) => v.trim())
        : [];
      let tailscaleIp: string | null = null;
      let tailscaleIpv6: string | null = null;
      for (const ip of ips) {
        if (!tailscaleIp && isTailscaleIpv4(ip)) {
          tailscaleIp = ip;
        } else if (!tailscaleIpv6 && ip.includes(":")) {
          tailscaleIpv6 = ip;
        }
      }
      if (tailscaleIp && selfIps.has(tailscaleIp)) continue;

      const rawDns = typeof rec.DNSName === "string" ? rec.DNSName.trim().replace(/\.+$/, "") : "";
      const dnsName = rawDns && rawDns.includes(".") ? rawDns : null;
      const rawHostName = typeof rec.HostName === "string" ? rec.HostName.trim() : "";
      const hostName =
        rawHostName || (dnsName ? dnsName.split(".")[0] || dnsName : tailscaleIp || peerId);
      if (!tailscaleIp && !dnsName && !tailscaleIpv6) continue;

      peers.push({
        id: peerId,
        hostName,
        dnsName,
        tailscaleIp,
        tailscaleIpv6,
        os: typeof rec.OS === "string" && rec.OS.trim() ? rec.OS.trim() : null,
        online: rec.Online === true,
        active: rec.Active === true,
        relay: typeof rec.Relay === "string" && rec.Relay.trim() ? rec.Relay.trim() : null,
      });
    }

    peers.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return a.hostName.localeCompare(b.hostName);
    });
    return peers;
  } catch {
    return [];
  }
}

/**
 * Discovers peer devices on the same Tailnet using `tailscale status --json`.
 * Returns an empty list if Tailscale is unavailable, stopped, or has no peers.
 */
export function discoverTailnetPeersFromCli(options?: {
  runTailscale?: (args: string[]) => string | null;
}): DiscoveredTailnetPeerRaw[] {
  const rawRun = options?.runTailscale ?? defaultRunTailscaleCli;
  let statusRaw: string | null = null;
  try {
    const out = rawRun(["status", "--json"]);
    statusRaw = typeof out === "string" && out.trim() ? out.trim() : null;
  } catch {
    return [];
  }
  return parseTailnetPeersStatusJson(statusRaw);
}

export async function discoverTailnetPeersFromCliAsync(options?: {
  runTailscaleAsync?: (args: string[]) => Promise<string | null>;
}): Promise<DiscoveredTailnetPeerRaw[]> {
  const rawRunAsync = options?.runTailscaleAsync ?? defaultRunTailscaleCliAsync;
  let statusRaw: string | null = null;
  try {
    const out = await rawRunAsync(["status", "--json"]);
    statusRaw = typeof out === "string" && out.trim() ? out.trim() : null;
  } catch {
    return [];
  }
  return parseTailnetPeersStatusJson(statusRaw);
}

/**
 * Builds the candidate HTTP access URLs (Tailscale, MagicDNS, LAN, and preferred URL)
 * from the discovered network information and listening port.
 */
export function buildRemoteAccessUrls(
  networkInfo: TailscaleNetworkInfo,
  port: number,
): RemoteAccessUrls {
  const { tailscaleIp, magicDnsName, lanIp } = networkInfo;
  const tailscaleUrl = tailscaleIp && port > 0 ? `http://${tailscaleIp}:${port}` : null;
  const magicDnsUrl = magicDnsName && port > 0 ? `http://${magicDnsName}:${port}` : null;
  const lanUrl = lanIp && port > 0 ? `http://${lanIp}:${port}` : null;
  const preferredHost = tailscaleIp ?? magicDnsName ?? lanIp ?? "127.0.0.1";
  const url = port > 0 ? `http://${preferredHost}:${port}` : null;
  return {
    url,
    tailscaleUrl,
    magicDnsUrl,
    lanUrl,
  };
}
