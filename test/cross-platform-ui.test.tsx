import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskSidebar } from "../src/renderer/components/TaskSidebar.js";
import { compactDisplayPath, getDesktopPlatform, isMacDesktopPlatform } from "../src/renderer/lib/platform.js";
import { inferProjectFromFilePath } from "../src/renderer/lib/right-pane-tabs.js";

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
  vi.unstubAllGlobals();
});

function renderSidebar() {
  return renderToStaticMarkup(
    React.createElement(TaskSidebar, {
      projects: [],
      tasks: [],
      questions: [],
      locale: "ja",
      defaultIntegrationMode: "feature-branch",
      selectedProjectId: null,
      selectedTaskId: null,
      onSelectProjectFilter: vi.fn(),
      onAddProject: vi.fn(),
      onScanDirectory: vi.fn(),
      onRescanProjects: vi.fn(),
      onRemoveProject: vi.fn(),
      onMentionProject: vi.fn(),
      onSelectTask: vi.fn(),
      onOpenPreviewUrl: vi.fn(),
      onMentionTask: vi.fn(),
      onUpdateTaskStatus: vi.fn(),
      onStopWorker: vi.fn(),
      onDeleteTask: vi.fn(),
    }),
  );
}

describe("Renderer cross-platform layout & Windows path handling", () => {
  it("compacts Windows, macOS, and Linux paths cleanly for mention popovers", () => {
    expect(compactDisplayPath("C:\\Users\\alice\\work\\org\\conductor")).toBe("~/…/org/conductor");
    expect(compactDisplayPath("/Users/alice/work/org/conductor")).toBe("~/…/org/conductor");
    expect(compactDisplayPath("/home/alice/work/org/conductor")).toBe("~/…/org/conductor");
    expect(compactDisplayPath("D:\\repos\\team\\sub\\conductor")).toBe("D:/…/sub/conductor");
  });

  it("matches Windows project paths case-insensitively in inferProjectFromFilePath", () => {
    const proj = inferProjectFromFilePath("c:\\Work\\Conductor\\src\\main\\index.ts", [
      {
        id: "p1",
        name: "Conductor",
        path: "C:\\Work\\Conductor",
        colorHex: "#6366f1",
        gitBranch: "main",
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(proj?.id).toBe("p1");
  });

  it("omits macOS traffic-light left padding on Windows (win32) and Linux while keeping it on macOS (darwin)", () => {
    (globalThis as Record<string, unknown>).window = {
      conductor: { platform: "win32" },
    };
    expect(isMacDesktopPlatform()).toBe(false);

    const winHtml = renderSidebar();
    expect(winHtml).not.toContain("pl-[74px]");
    expect(winHtml).toContain("pl-3");

    (globalThis as Record<string, unknown>).window = {
      conductor: { platform: "linux" },
    };
    expect(isMacDesktopPlatform()).toBe(false);

    const linuxHtml = renderSidebar();
    expect(linuxHtml).not.toContain("pl-[74px]");
    expect(linuxHtml).toContain("pl-3");

    (globalThis as Record<string, unknown>).window = {
      conductor: { platform: "darwin" },
    };
    expect(isMacDesktopPlatform()).toBe(true);

    const macHtml = renderSidebar();
    expect(macHtml).toContain("pl-[74px]");
  });

  it("ignores Node.js built-in host navigator in SSR tests regardless of CI runner OS", () => {
    delete (globalThis as Record<string, unknown>).window;

    vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "Node.js/22" });
    expect(getDesktopPlatform()).toBe("darwin");
    expect(isMacDesktopPlatform()).toBe(true);
    expect(renderSidebar()).toContain("pl-[74px]");

    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Node.js/22" });
    expect(getDesktopPlatform()).toBe("darwin");
    expect(isMacDesktopPlatform()).toBe(true);

    // Real browser window (non-Node UA) still falls back to navigator when window.conductor is absent
    (globalThis as Record<string, unknown>).window = {
      navigator: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" },
    };
    expect(getDesktopPlatform()).toBe("linux");
    expect(isMacDesktopPlatform()).toBe(false);
    expect(renderSidebar()).not.toContain("pl-[74px]");

    (globalThis as Record<string, unknown>).window = {
      navigator: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    };
    expect(getDesktopPlatform()).toBe("win32");
    expect(isMacDesktopPlatform()).toBe(false);
  });
});
