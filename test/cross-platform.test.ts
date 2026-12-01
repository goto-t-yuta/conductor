import type { ChildProcess, SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAppIconPath } from "../src/main/app-icon.js";
import {
  buildChromeCdpLaunchArgs,
  detectChromiumExecutable,
  getCdpSelectAllModifier,
  queryWindowsRegistryAppPath,
} from "../src/main/browser-detector.js";
import { resolveConductorUserDataPath } from "../src/main/instance-lock.js";
import {
  buildOsOpenCommand,
  expandHomePath,
  findPathEnvKey,
  isFilesystemRoot,
  isWithinDirectoryCrossPlatform,
  normalizePathForCompare,
  normalizePathForOsShell,
  parseFileUrlToLocalPath,
  prepareSpawnCommand,
  resolveDefaultAppDataDir,
  resolveExecutableInPath,
  resolveExecutableViaSystem,
  resolveNpmCmdShimScript,
  stripLeadingSlashBeforeWindowsDrive,
  terminateProcessTree,
  terminateProcessTreeSync,
} from "../src/main/platform.js";
import { detectLanIpv4FromInterfaces } from "../src/main/remote-server.js";
import {
  enrichedEnvironment,
  resolveAgyExecutable,
  resolveClaudeExecutable,
  resolveCodexExecutable,
  resolveGhExecutable,
  resolveGitExecutable,
} from "../src/main/shell-env.js";
import {
  buildTerminalEnvironment,
  resolveDefaultShell,
  TerminalManager,
  type NodePtyModuleLike,
  type NodePtyProcessLike,
} from "../src/main/terminal-manager.js";
import { formatSpeechRecognitionError } from "../src/shared/voice.js";

const REPO_ROOT = path.resolve(__dirname, "..");

afterEach(() => {
  vi.useRealTimers();
});

describe("Cross-platform paths & data directories", () => {
  it("expands ~, ~/, and ~\\ safely without mangling ~username", () => {
    expect(expandHomePath("~", "C:\\Users\\alice", "win32")).toBe("C:\\Users\\alice");
    expect(expandHomePath("~/docs/a.md", "C:\\Users\\alice", "win32")).toBe(
      "C:\\Users\\alice\\docs\\a.md",
    );
    expect(expandHomePath("~\\docs\\a.md", "C:\\Users\\alice", "win32")).toBe(
      "C:\\Users\\alice\\docs\\a.md",
    );
    expect(expandHomePath("~bob/docs", "/Users/alice", "darwin")).toBe("~bob/docs");
  });

  it("resolves OS-standard appData directories for win32, darwin, and linux", () => {
    expect(
      resolveDefaultAppDataDir({
        platform: "win32",
        env: { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" },
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Roaming");

    expect(
      resolveDefaultAppDataDir({
        platform: "win32",
        env: { USERPROFILE: "C:\\Users\\alice" },
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Roaming");

    expect(
      resolveDefaultAppDataDir({
        platform: "darwin",
        homeDir: "/Users/alice",
        env: {},
      }),
    ).toBe("/Users/alice/Library/Application Support");

    expect(
      resolveDefaultAppDataDir({
        platform: "linux",
        homeDir: "/home/alice",
        env: { XDG_CONFIG_HOME: "/home/alice/.myconfig" },
      }),
    ).toBe("/home/alice/.myconfig");
  });

  it("resolves Conductor userData directory on Windows using APPDATA when appDataDir is omitted", () => {
    const winEnv = { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" };
    expect(
      resolveConductorUserDataPath({
        isPackaged: true,
        platform: "win32",
        env: winEnv,
      }),
    ).toEqual({
      userDataDir: "C:\\Users\\alice\\AppData\\Roaming\\Conductor",
      mode: "prod",
    });

    expect(
      resolveConductorUserDataPath({
        isPackaged: false,
        platform: "win32",
        env: winEnv,
      }),
    ).toEqual({
      userDataDir: "C:\\Users\\alice\\AppData\\Roaming\\Conductor-Dev",
      mode: "dev",
    });
  });

  it("handles case-insensitive path comparison, root detection, and OS shell path normalization on Windows", () => {
    expect(normalizePathForCompare("C:\\Work\\Repo\\", "win32")).toBe("c:/work/repo");
    expect(normalizePathForCompare("c:/work/repo", "win32")).toBe("c:/work/repo");
    expect(normalizePathForCompare("/Users/Alice/Repo/", "darwin")).toBe("/users/alice/repo");
    expect(normalizePathForCompare("/home/Alice/Repo/", "linux")).toBe("/home/Alice/Repo");

    expect(isWithinDirectoryCrossPlatform("c:\\Work\\Repo\\src\\a.ts", "C:\\Work\\Repo", "win32")).toBe(
      true,
    );
    expect(isWithinDirectoryCrossPlatform("C:\\Work\\Other\\a.ts", "C:\\Work\\Repo", "win32")).toBe(
      false,
    );

    expect(isFilesystemRoot("/")).toBe(true);
    expect(isFilesystemRoot("C:\\")).toBe(true);
    expect(isFilesystemRoot("D:/")).toBe(true);
    expect(isFilesystemRoot("C:\\Users\\alice")).toBe(false);

    expect(normalizePathForOsShell("C:/Users/alice/docs/readme.md", "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\docs\\readme.md",
    );
    expect(normalizePathForOsShell("/C:/Users/alice/docs/readme.md", "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\docs\\readme.md",
    );
    expect(normalizePathForOsShell("file:///C:/Users/alice/docs/readme.md", "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\docs\\readme.md",
    );
    expect(normalizePathForOsShell("~/docs/readme.md", "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\docs\\readme.md",
    );

    // Leading-slash Windows drive normalization & cross-platform file:// URL parsing
    expect(stripLeadingSlashBeforeWindowsDrive("/C:/Users/punip/shot.png", "win32")).toBe(
      "C:/Users/punip/shot.png",
    );
    expect(stripLeadingSlashBeforeWindowsDrive("\\C:\\Users\\punip\\shot.png", "win32")).toBe(
      "C:\\Users\\punip\\shot.png",
    );
    expect(stripLeadingSlashBeforeWindowsDrive("//C:/Users/punip/shot.png", "win32")).toBe(
      "C:/Users/punip/shot.png",
    );
    expect(stripLeadingSlashBeforeWindowsDrive("\\\\server\\share\\shot.png", "win32")).toBe(
      "\\\\server\\share\\shot.png",
    );
    expect(stripLeadingSlashBeforeWindowsDrive("/Users/alice/shot.png", "win32")).toBe(
      "/Users/alice/shot.png",
    );
    // No-op on POSIX platforms so POSIX paths are never altered
    expect(stripLeadingSlashBeforeWindowsDrive("/C:/Users/punip/shot.png", "darwin")).toBe(
      "/C:/Users/punip/shot.png",
    );
    expect(stripLeadingSlashBeforeWindowsDrive("/Users/alice/shot.png", "linux")).toBe(
      "/Users/alice/shot.png",
    );

    expect(parseFileUrlToLocalPath("file:///C:/Users/punip/shot.png", "win32")).toEqual({
      filePath: "C:\\Users\\punip\\shot.png",
      hash: null,
    });
    expect(parseFileUrlToLocalPath("file://C:/Users/punip/shot.png#L10", "win32")).toEqual({
      filePath: "C:\\Users\\punip\\shot.png",
      hash: "L10",
    });
    expect(parseFileUrlToLocalPath("file:////C:/Users/punip/shot.png", "win32")).toEqual({
      filePath: "C:\\Users\\punip\\shot.png",
      hash: null,
    });
    expect(parseFileUrlToLocalPath("file://C%3A/Users/punip/shot.png", "win32")).toEqual({
      filePath: "C:\\Users\\punip\\shot.png",
      hash: null,
    });
    expect(parseFileUrlToLocalPath("file:///Users/alice/shot.png#top", "darwin")).toEqual({
      filePath: "/Users/alice/shot.png",
      hash: "top",
    });
    expect(
      isWithinDirectoryCrossPlatform("/C:/Work/Repo/src/a.ts", "C:\\Work\\Repo", "win32"),
    ).toBe(true);
  });

  it("prefers build/icon.ico on Windows with build/icon.png fallback", () => {
    const winIco = resolveAppIconPath({
      mainDir: path.join(REPO_ROOT, "dist/main"),
      platform: "win32",
    });
    expect(winIco).toBe(path.join(REPO_ROOT, "build/icon.ico"));

    const winFallbackPng = resolveAppIconPath({
      mainDir: "/app/dist/main",
      platform: "win32",
      existsSync: (p) => p.endsWith("icon.png"),
    });
    expect(winFallbackPng).toBe(path.normalize(path.resolve("/app/dist/main", "../../build/icon.png")));
  });
});

describe("Cross-platform executable resolution, npm .cmd shim unwrapping & enriched env", () => {
  it("resolves codex, agy, claude (including VS Code win32 SDK), gh, and git on Windows", () => {
    const winEnv: NodeJS.ProcessEnv = {
      USERPROFILE: "C:\\Users\\dev",
      APPDATA: "C:\\Users\\dev\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      Path: "C:\\Windows\\System32;C:\\Program Files\\Git\\cmd",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    };

    const existingWinFiles = new Set([
      "C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd",
      "C:\\Users\\dev\\.local\\bin\\agy.exe",
      "C:\\Users\\dev\\.vscode\\extensions\\ms-vscode.vscode-claude-sdk-1.2.3\\node_modules\\@anthropic-ai\\claude-agent-sdk-win32-x64\\claude.exe",
      "C:\\Program Files\\GitHub CLI\\gh.exe",
      "C:\\Program Files\\Git\\cmd\\git.exe",
    ]);
    const checkExec = (p: string) => existingWinFiles.has(p);

    expect(
      resolveCodexExecutable({
        platform: "win32",
        env: winEnv,
        checkExecutable: checkExec,
        resolveViaSystem: () => null,
      }),
    ).toBe("C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd");

    expect(
      resolveAgyExecutable({
        platform: "win32",
        env: winEnv,
        checkExecutable: checkExec,
        resolveViaSystem: () => null,
      }),
    ).toBe("C:\\Users\\dev\\.local\\bin\\agy.exe");

    expect(
      resolveClaudeExecutable({
        platform: "win32",
        env: winEnv,
        checkExecutable: checkExec,
        existsSync: (p) => p === "C:\\Users\\dev\\.vscode\\extensions",
        readDirSync: () => ["ms-vscode.vscode-claude-sdk-1.2.3"],
        resolveViaSystem: () => null,
      }),
    ).toBe(
      "C:\\Users\\dev\\.vscode\\extensions\\ms-vscode.vscode-claude-sdk-1.2.3\\node_modules\\@anthropic-ai\\claude-agent-sdk-win32-x64\\claude.exe",
    );

    expect(
      resolveGhExecutable({
        platform: "win32",
        env: winEnv,
        checkExecutable: checkExec,
        resolveViaSystem: () => null,
      }),
    ).toBe("C:\\Program Files\\GitHub CLI\\gh.exe");

    expect(
      resolveGitExecutable({
        platform: "win32",
        env: winEnv,
        checkExecutable: checkExec,
        resolveViaSystem: () => null,
      }),
    ).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
  });

  it("searches PATH with ; delimiter and prefers .exe over .cmd on Windows", () => {
    const winEnv: NodeJS.ProcessEnv = {
      Path: "C:\\tools;C:\\Users\\dev\\AppData\\Roaming\\npm",
      PATHEXT: ".CMD;.EXE;.BAT",
    };
    const found = resolveExecutableInPath("codex", {
      platform: "win32",
      env: winEnv,
      checkExecutable: (p) =>
        p === "C:\\tools\\codex.cmd" || p === "C:\\tools\\codex.exe",
    });
    expect(found).toBe("C:\\tools\\codex.exe");
  });

  it("uses where.exe on Windows in resolveExecutableViaSystem and prefers .exe over .cmd", () => {
    const execMock = vi.fn().mockReturnValue(
      "C:\\Users\\dev\\npm\\codex\r\nC:\\Users\\dev\\npm\\codex.cmd\r\nC:\\tools\\codex.exe\r\n",
    );
    const resolved = resolveExecutableViaSystem("codex", {
      platform: "win32",
      env: {},
      execFileSyncImpl: execMock as unknown as typeof import("node:child_process").execFileSync,
      checkExecutable: () => true,
    });
    expect(execMock).toHaveBeenCalledWith(
      "where.exe",
      ["codex"],
      expect.objectContaining({ windowsHide: true }),
    );
    expect(resolved).toBe("C:\\tools\\codex.exe");
  });

  it("unwraps Windows npm .cmd shims to direct node execution and falls back to shell:true for batch files", () => {
    const shimContent = [
      "@ECHO off",
      "GOTO start",
      ":start",
      '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    ].join("\r\n");

    const script = resolveNpmCmdShimScript("C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd", {
      readFileSyncImpl: () => shimContent,
      existsSyncImpl: (p) =>
        p === "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
    });
    expect(script).toBe(
      "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
    );

    const unwrapped = prepareSpawnCommand(
      "C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd",
      ["app-server"],
      {
        platform: "win32",
        resolveShimScript: () => script,
        resolveNodeBin: () => "C:\\Program Files\\nodejs\\node.exe",
      },
    );
    expect(unwrapped).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [script, "app-server"],
      shell: false,
      windowsHide: true,
    });

    const rawBatch = prepareSpawnCommand("C:\\tools\\custom-cli.bat", ["--help"], {
      platform: "win32",
      resolveShimScript: () => null,
    });
    expect(rawBatch).toEqual({
      command: "C:\\tools\\custom-cli.bat",
      args: ["--help"],
      shell: true,
      windowsHide: true,
    });

    const nativeExe = prepareSpawnCommand("C:\\tools\\agy.exe", ["acp"], {
      platform: "win32",
    });
    expect(nativeExe).toEqual({
      command: "C:\\tools\\agy.exe",
      args: ["acp"],
      shell: false,
      windowsHide: true,
    });
  });

  it("preserves exact Windows Path env key, uses semicolon delimiter, and deduplicates case-insensitively", () => {
    const baseEnv: NodeJS.ProcessEnv = {
      USERPROFILE: "C:\\Users\\dev",
      APPDATA: "C:\\Users\\dev\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      Path: "C:\\Windows\\System32;c:\\program files\\git\\cmd",
    };
    expect(findPathEnvKey(baseEnv)).toBe("Path");

    const enriched = enrichedEnvironment(
      { GIT_TERMINAL_PROMPT: "0" },
      {
        platform: "win32",
        baseEnv,
        existsSync: (d) =>
          d === "C:\\Users\\dev\\AppData\\Roaming\\npm" || d === "C:\\Program Files\\Git\\cmd",
      },
    );

    expect(enriched.PATH).toBeUndefined();
    expect(enriched.Path).toBe(
      "C:\\Users\\dev\\AppData\\Roaming\\npm;C:\\Program Files\\Git\\cmd;C:\\Windows\\System32",
    );
    expect(enriched.GIT_TERMINAL_PROMPT).toBe("0");

    const termEnv = buildTerminalEnvironment("win32", {
      Path: "C:\\Windows\\System32",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(termEnv.Path).toBe("C:\\Windows\\System32");
    expect(termEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});

describe("Cross-platform shell / PTY / ConPTY fallback", () => {
  it("prefers pwsh.exe (PowerShell 7+) on Windows, then Windows PowerShell, then COMSPEC", () => {
    const pwsh = resolveDefaultShell(
      "win32",
      {
        ProgramFiles: "C:\\Program Files",
        SystemRoot: "C:\\Windows",
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      },
      (p) =>
        p === "C:\\Program Files\\PowerShell\\7\\pwsh.exe" ||
        p === "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(pwsh).toEqual({ shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: [] });
  });

  it("passes useConpty:true on Windows and retries with useConpty:false if ConPTY fails", () => {
    const spawnCalls: Array<Record<string, unknown>> = [];
    const fakeProc: NodePtyProcessLike = {
      pid: 4321,
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      onData: () => ({ dispose: vi.fn() }),
      onExit: () => ({ dispose: vi.fn() }),
    };

    const mockPty: NodePtyModuleLike = {
      spawn: (_file, _args, options) => {
        spawnCalls.push({ ...options });
        if (options.useConpty === true) {
          throw new Error("ConPTY unavailable on legacy Windows");
        }
        return fakeProc;
      },
    };

    const manager = new TerminalManager({
      platform: "win32",
      env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe" },
      onData: vi.fn(),
      onExit: vi.fn(),
      loadNodePty: () => mockPty,
    });

    const created = manager.create({ cols: 100, rows: 30 });
    expect(created.ok).toBe(true);
    expect(spawnCalls).toHaveLength(2);
    expect(spawnCalls[0]?.useConpty).toBe(true);
    expect(spawnCalls[1]?.useConpty).toBe(false);
  });
});

describe("Cross-platform process tree termination", () => {
  it("uses taskkill.exe /pid <pid> /T /F on Windows", () => {
    const unref = vi.fn();
    const spawnCalls: Array<{ cmd: string; args: string[]; opts: SpawnOptions }> = [];
    const fakeKiller = {
      on: vi.fn(),
      unref,
    } as unknown as ChildProcess;

    terminateProcessTree(
      { pid: 9876, kill: vi.fn(() => true) },
      {
        platform: "win32",
        spawnFn: (cmd, args, opts) => {
          spawnCalls.push({ cmd, args, opts });
          return fakeKiller;
        },
      },
    );

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]?.cmd).toBe("taskkill.exe");
    expect(spawnCalls[0]?.args).toEqual(["/pid", "9876", "/T", "/F"]);
    expect(spawnCalls[0]?.opts.windowsHide).toBe(true);
    expect(unref).toHaveBeenCalledTimes(1);

    const execSyncMock = vi.fn();
    terminateProcessTreeSync(9876, {
      platform: "win32",
      execFileSyncImpl: execSyncMock as unknown as typeof import("node:child_process").execFileSync,
    });
    expect(execSyncMock).toHaveBeenCalledWith(
      "taskkill.exe",
      ["/pid", "9876", "/T", "/F"],
      expect.objectContaining({ windowsHide: true }),
    );
  });

  it("sends SIGTERM and escalates to SIGKILL after grace period on POSIX", () => {
    vi.useFakeTimers();
    const signals: Array<NodeJS.Signals | number | undefined> = [];
    const proc = {
      pid: 2222,
      kill: vi.fn((sig?: NodeJS.Signals | number) => {
        signals.push(sig);
        return true;
      }),
    };

    let exited = false;
    terminateProcessTree(proc, {
      platform: "darwin",
      initialSignal: "SIGTERM",
      forceAfterMs: 500,
      isExited: () => exited,
    });

    expect(signals).toEqual(["SIGTERM"]);
    vi.advanceTimersByTime(500);
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);

    // Cancelling timer prevents SIGKILL when process already exited
    signals.length = 0;
    exited = true;
    const cancel = terminateProcessTree(proc, {
      platform: "linux",
      initialSignal: "SIGTERM",
      forceAfterMs: 500,
      isExited: () => exited,
    });
    vi.advanceTimersByTime(600);
    expect(signals).toEqual(["SIGTERM"]);
    cancel();
  });
});

describe("Cross-platform OS open commands, Chromium/CDP detection & network/voice helpers", () => {
  it("builds OS-appropriate open and reveal commands across macOS, Windows, and Linux", () => {
    expect(buildOsOpenCommand("https://example.com", { platform: "darwin" })).toEqual({
      command: "open",
      args: ["https://example.com"],
      windowsHide: true,
    });
    expect(buildOsOpenCommand("/tmp/report.md", { platform: "darwin", revealInFolder: true })).toEqual({
      command: "open",
      args: ["-R", "/tmp/report.md"],
      windowsHide: true,
    });

    expect(buildOsOpenCommand("https://example.com", { platform: "win32" })).toEqual({
      command: "cmd.exe",
      args: ["/d", "/s", "/c", "start", "", "https://example.com"],
      windowsHide: true,
    });
    expect(
      buildOsOpenCommand("C:/Users/alice/report.md", { platform: "win32", revealInFolder: true }),
    ).toEqual({
      command: "explorer.exe",
      args: ["/select,C:\\Users\\alice\\report.md"],
      windowsHide: false,
    });

    expect(buildOsOpenCommand("https://example.com", { platform: "linux" })).toEqual({
      command: "xdg-open",
      args: ["https://example.com"],
      windowsHide: true,
    });
  });

  it("detects Chrome / Edge across Windows Program Files, LocalAppData, Registry, macOS, and Linux", () => {
    const winChrome = detectChromiumExecutable({
      platform: "win32",
      env: {
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      },
      checkExecutable: (p) => p === "C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      queryWindowsRegistry: () => null,
    });
    expect(winChrome).toEqual({
      executablePath: "C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      browserKind: "chrome",
      source: "standard-path",
    });

    const winRegistryChrome = detectChromiumExecutable({
      platform: "win32",
      env: { USERPROFILE: "C:\\Users\\alice" },
      checkExecutable: (p) => p === "D:\\Custom\\Chrome\\chrome.exe",
      queryWindowsRegistry: (key) =>
        key.includes("chrome.exe") ? "D:\\Custom\\Chrome\\chrome.exe" : null,
    });
    expect(winRegistryChrome).toEqual({
      executablePath: "D:\\Custom\\Chrome\\chrome.exe",
      browserKind: "chrome",
      source: "registry",
    });

    const parsedReg = queryWindowsRegistryAppPath(
      "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
      (() =>
        "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe\r\n    (Default)    REG_SZ    C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\r\n") as unknown as typeof import("node:child_process").execFileSync,
    );
    expect(parsedReg).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");

    const macChrome = detectChromiumExecutable({
      platform: "darwin",
      homeDir: "/Users/alice",
      env: {},
      checkExecutable: (p) => p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    });
    expect(macChrome?.browserKind).toBe("chrome");
    expect(macChrome?.source).toBe("standard-path");

    const envOverride = detectChromiumExecutable({
      platform: "win32",
      env: { CONDUCTOR_CHROME_PATH: "E:\\Browsers\\chromium.exe" },
      checkExecutable: (p) => p === "E:\\Browsers\\chromium.exe",
    });
    expect(envOverride).toEqual({
      executablePath: "E:\\Browsers\\chromium.exe",
      browserKind: "custom",
      source: "env",
    });
  });

  it("builds CDP launch arguments and selects platform-appropriate Select-All modifier", () => {
    const args = buildChromeCdpLaunchArgs({
      port: 9333,
      userDataDir: "C:\\Temp\\cdp-profile",
      headless: true,
      url: "http://127.0.0.1:5179",
    });
    expect(args).toEqual([
      "--remote-debugging-port=9333",
      "--no-first-run",
      "--no-default-browser-check",
      "--user-data-dir=C:\\Temp\\cdp-profile",
      "--headless=new",
      "http://127.0.0.1:5179",
    ]);

    expect(getCdpSelectAllModifier("darwin")).toBe(4);
    expect(getCdpSelectAllModifier("win32")).toBe(2);
    expect(getCdpSelectAllModifier("linux")).toBe(2);
  });

  it("prioritizes physical Wi-Fi / Ethernet over WSL/Hyper-V virtual adapters on Windows", () => {
    const lanIp = detectLanIpv4FromInterfaces({
      "vEthernet (WSL)": [
        {
          address: "172.24.80.1",
          netmask: "255.255.240.0",
          family: "IPv4",
          mac: "00:15:5d:00:00:01",
          internal: false,
          cidr: "172.24.80.1/20",
        },
      ],
      "Wi-Fi": [
        {
          address: "192.168.1.42",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.42/24",
        },
      ],
    });
    expect(lanIp).toBe("192.168.1.42");
  });

  it("provides Windows Win+H voice fallback guidance on win32", () => {
    const winMsgJa = formatSpeechRecognitionError("unsupported", "ja", "win32");
    expect(winMsgJa).toContain("Win+H");
    expect(winMsgJa).not.toContain("macOS");

    const winMsgEn = formatSpeechRecognitionError("not-allowed", "en", "win32");
    expect(winMsgEn).toContain("Windows");
    expect(winMsgEn).toContain("Win+H");
  });
});

describe("Cross-platform packaging & build scripts configuration", () => {
  it("packages and unpacks node-pty native binaries and Windows icon in electron-builder.yml", () => {
    const cfg = fs.readFileSync(path.join(REPO_ROOT, "electron-builder.yml"), "utf8");
    expect(cfg).toContain("asarUnpack:");
    expect(cfg).toContain("node-pty");
    expect(cfg).toContain("build/icon.ico");
    expect(cfg).toContain("requestedExecutionLevel: asInvoker");
    expect(cfg).toContain("target: nsis");
    expect(cfg).toContain("target: portable");
  });

  it("avoids hardcoded POSIX-only electron/pnpm invocation in scripts/dev.mjs", () => {
    const devScript = fs.readFileSync(path.join(REPO_ROOT, "scripts/dev.mjs"), "utf8");
    expect(devScript).toContain("taskkill.exe");
    expect(devScript).toContain("process.execPath");
    expect(devScript).toContain("electron.cmd");
  });
});
