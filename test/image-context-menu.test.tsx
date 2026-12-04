import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  copyImageToClipboard,
  extractConductorMediaImagePath,
  openImageInDefaultApp,
  parseDataUrlToBuffer,
  resolveImageBytesForAction,
  sanitizeSaveFileName,
  saveImageAs,
} from "../src/main/image-actions.js";
import {
  buildImageContextMenuItems,
  extractLocalPathFromConductorMediaUrl,
  handleImageElementContextMenu,
  ImageContextMenuPopup,
  ImageContextMenuProvider,
  normalizeImageContextMenuTarget,
  resolveRevealInFolderLabel,
} from "../src/renderer/components/ImageContextMenu.js";
import { ImageLightboxModal } from "../src/renderer/components/ImageLightboxModal.js";
import { ImageViewerPane } from "../src/renderer/components/ImageViewerPane.js";
import { MarkdownView } from "../src/renderer/components/MarkdownView.js";
import { t } from "../src/shared/i18n.js";
import type { ImageViewerTab } from "../src/renderer/lib/image-viewer.js";

const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BYTES.toString("base64")}`;
const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

describe("Main-process image actions (src/main/image-actions.ts)", () => {
  it("extracts local file paths from conductor-media://local/image URLs", () => {
    expect(
      extractConductorMediaImagePath(
        "conductor-media://local/image?path=%2FUsers%2Fdev%2Fshots%2Fui%20preview.png&v=12345",
      ),
    ).toBe("/Users/dev/shots/ui preview.png");
    expect(extractConductorMediaImagePath("conductor-media://local/video?path=%2Ftmp%2Fa.mp4")).toBeNull();
    expect(extractConductorMediaImagePath("https://example.com/a.png")).toBeNull();
    expect(extractConductorMediaImagePath("")).toBeNull();
  });

  it("parses base64 and URL-encoded image data URLs while rejecting non-image or malformed payloads", () => {
    const png = parseDataUrlToBuffer(TINY_PNG_DATA_URL);
    expect(png.ok).toBe(true);
    if (png.ok) {
      expect(png.mimeType).toBe("image/png");
      expect(png.buffer.equals(TINY_PNG_BYTES)).toBe(true);
    }

    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
    const svg = parseDataUrlToBuffer(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`);
    expect(svg.ok).toBe(true);
    if (svg.ok) {
      expect(svg.mimeType).toBe("image/svg+xml");
      expect(svg.buffer.toString("utf8")).toBe(svgText);
    }

    expect(parseDataUrlToBuffer("data:text/html;base64,PGgxPmg8L2gxPg==").ok).toBe(false);
    expect(parseDataUrlToBuffer("not-a-data-url").ok).toBe(false);
    expect(parseDataUrlToBuffer("data:image/png;base64,").ok).toBe(false);
  });

  it("sanitizes Save As filenames safely across OSes", () => {
    expect(sanitizeSaveFileName("/Users/dev/chart.png", ".png")).toBe("chart.png");
    expect(sanitizeSaveFileName("https://example.com/assets/diagram%20v2.webp?x=1", ".png")).toBe(
      "diagram v2.webp",
    );
    expect(sanitizeSaveFileName("Report: Q4/2026 *final*", ".png")).toBe("2026 _final_.png");
    expect(sanitizeSaveFileName("...", ".jpg")).toBe("image.jpg");
    expect(sanitizeSaveFileName(undefined, ".svg")).toBe("image.svg");
  });

  it("copies local PNG directly via nativeImage + clipboard and requests rasterization when nativeImage is empty", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-img-copy-"));
    try {
      const pngPath = path.join(tmpDir, "chart.png");
      fs.writeFileSync(pngPath, TINY_PNG_BYTES);

      const fakeImg = { isEmpty: () => false };
      const createFromBuffer = vi.fn().mockReturnValue(fakeImg);
      const writeImage = vi.fn();

      const res = await copyImageToClipboard(
        { filePath: pngPath },
        { nativeImage: { createFromBuffer }, clipboard: { writeImage } },
      );
      expect(res).toEqual({ ok: true });
      expect(createFromBuffer).toHaveBeenCalledTimes(1);
      expect(writeImage).toHaveBeenCalledWith(fakeImg);

      // Simulate SVG/WebP where Electron nativeImage.createFromBuffer returns an empty image
      const svgPath = path.join(tmpDir, "diagram.svg");
      const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      fs.writeFileSync(svgPath, svgContent, "utf8");

      const emptyImg = { isEmpty: () => true };
      const writeImage2 = vi.fn();
      const svgRes = await copyImageToClipboard(
        { src: `conductor-media://local/image?path=${encodeURIComponent(svgPath)}` },
        {
          nativeImage: { createFromBuffer: () => emptyImg },
          clipboard: { writeImage: writeImage2 },
        },
      );
      expect(svgRes.ok).toBe(false);
      expect(svgRes.needsRasterize).toBe(true);
      expect(svgRes.dataUrl).toBe(
        `data:image/svg+xml;base64,${Buffer.from(svgContent, "utf8").toString("base64")}`,
      );
      expect(writeImage2).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("saves local, data URL, and remote HTTPS images via save dialog and handles cancellation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-img-save-"));
    try {
      const srcPath = path.join(tmpDir, "source-chart.png");
      const outPath = path.join(tmpDir, "saved-copy.png");
      fs.writeFileSync(srcPath, TINY_PNG_BYTES);

      const showSaveDialog = vi.fn().mockResolvedValue({ canceled: false, filePath: outPath });
      const res = await saveImageAs(
        { filePath: srcPath },
        {
          showSaveDialog,
          defaultDownloadsDir: path.join(tmpDir, "Downloads"),
        },
      );
      expect(res).toEqual({ ok: true, savedPath: outPath });
      expect(fs.readFileSync(outPath).equals(TINY_PNG_BYTES)).toBe(true);
      expect(showSaveDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultPath: path.join(tmpDir, "Downloads", "source-chart.png"),
        }),
      );

      // Canceled save dialog
      const canceled = await saveImageAs(
        { src: TINY_PNG_DATA_URL, label: "Inline Chart" },
        {
          showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }),
        },
      );
      expect(canceled).toEqual({ ok: false, canceled: true });

      // Remote HTTPS image fetch
      const remoteOut = path.join(tmpDir, "remote.png");
      const fakeFetch = vi.fn().mockResolvedValue(
        new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );
      const remoteRes = await saveImageAs(
        { src: "https://example.com/images/remote-diagram.png" },
        {
          fetchImpl: fakeFetch as unknown as typeof fetch,
          showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: remoteOut }),
        },
      );
      expect(remoteRes).toEqual({ ok: true, savedPath: remoteOut });
      expect(fs.readFileSync(remoteOut).equals(TINY_PNG_BYTES)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("falls back to inline data URL when remote tailnet local path does not exist on disk", async () => {
    const resolved = await resolveImageBytesForAction({
      filePath: "/remote/host/nonexistent/shot.png",
      src: TINY_PNG_DATA_URL,
      fileName: "shot.png",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.sourceKind).toBe("data");
      expect(resolved.buffer.equals(TINY_PNG_BYTES)).toBe(true);
    }
  });

  it("opens validated local images with openPath, remote HTTPS with openExternal, and blocks symlinks/unsafe schemes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-img-open-"));
    try {
      const pngPath = path.join(tmpDir, "preview.png");
      fs.writeFileSync(pngPath, TINY_PNG_BYTES);

      const openPath = vi.fn().mockResolvedValue("");
      const openExternal = vi.fn().mockResolvedValue(undefined);

      const localRes = await openImageInDefaultApp(
        { filePath: pathToFileURL(pngPath).toString() },
        { openPath, openExternal },
      );
      expect(localRes).toEqual({ ok: true });
      expect(openPath).toHaveBeenCalledWith(fs.realpathSync(pngPath));
      expect(openExternal).not.toHaveBeenCalled();

      // Symlink pointing to a shell script disguised as .png MUST be rejected
      const scriptPath = path.join(tmpDir, "evil.sh");
      fs.writeFileSync(scriptPath, "#!/bin/sh\necho hi\n", "utf8");
      const fakePngLink = path.join(tmpDir, "fake.png");
      fs.symlinkSync(scriptPath, fakePngLink);

      const openPath2 = vi.fn().mockResolvedValue("");
      const blocked = await openImageInDefaultApp(
        { filePath: fakePngLink },
        { openPath: openPath2, openExternal },
      );
      expect(blocked.ok).toBe(false);
      expect(openPath2).not.toHaveBeenCalled();

      // Remote HTTPS image opens externally
      const remoteRes = await openImageInDefaultApp(
        { src: "https://example.com/chart.png" },
        { openPath: openPath2, openExternal },
      );
      expect(remoteRes).toEqual({ ok: true });
      expect(openExternal).toHaveBeenCalledWith("https://example.com/chart.png");

      // Unsafe scheme blocked
      const unsafe = await openImageInDefaultApp(
        { src: "javascript:alert(1)" },
        { openPath: openPath2, openExternal: vi.fn() },
      );
      expect(unsafe.ok).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});

describe("Renderer ImageContextMenu helpers & UI (src/renderer/components/ImageContextMenu.tsx)", () => {
  it("normalizes local, conductor-media, remote HTTPS, and inline data URL targets accurately", () => {
    expect(
      extractLocalPathFromConductorMediaUrl(
        "conductor-media://local/image?path=%2Ftmp%2Fa%20b.png&v=1",
      ),
    ).toBe("/tmp/a b.png");

    const localFromMedia = normalizeImageContextMenuTarget({
      src: "conductor-media://local/image?path=%2FUsers%2Fdev%2Fdiagram.png&v=42",
      label: "Diagram",
    });
    expect(localFromMedia.localFilePath).toBe("/Users/dev/diagram.png");
    expect(localFromMedia.remoteUrl).toBeNull();
    expect(localFromMedia.copyTarget).toEqual({ kind: "path", value: "/Users/dev/diagram.png" });
    expect(localFromMedia.canOpenInDefaultApp).toBe(true);
    expect(localFromMedia.hasImageSource).toBe(true);

    const remote = normalizeImageContextMenuTarget({
      src: "https://example.com/assets/chart.png",
      label: "Chart",
    });
    expect(remote.localFilePath).toBeNull();
    expect(remote.remoteUrl).toBe("https://example.com/assets/chart.png");
    expect(remote.copyTarget).toEqual({
      kind: "url",
      value: "https://example.com/assets/chart.png",
    });
    expect(remote.canOpenInDefaultApp).toBe(true);

    const inlineData = normalizeImageContextMenuTarget({
      src: TINY_PNG_DATA_URL,
      label: "Inline PNG",
    });
    expect(inlineData.localFilePath).toBeNull();
    expect(inlineData.remoteUrl).toBeNull();
    expect(inlineData.copyTarget).toBeNull();
    expect(inlineData.canOpenInDefaultApp).toBe(false);
    expect(inlineData.hasImageSource).toBe(true);
  });

  it("builds the right menu items per source type, platform, and locale", () => {
    const localTarget = normalizeImageContextMenuTarget({
      filePath: "/Users/dev/shot.png",
      src: "conductor-media://local/image?path=%2FUsers%2Fdev%2Fshot.png",
    });
    const jaLocalItems = buildImageContextMenuItems("ja", localTarget, { platform: "darwin" });
    expect(jaLocalItems.map((i) => i.id)).toEqual([
      "copy-image",
      "save-image-as",
      "reveal-in-finder",
      "open-in-default-app",
      "copy-path-or-url",
    ]);
    expect(jaLocalItems.map((i) => i.label)).toEqual([
      t("ja", "imageMenu.copyImage"),
      t("ja", "imageMenu.saveAs"),
      t("ja", "imageMenu.revealInFinder"),
      t("ja", "imageMenu.openInDefaultApp"),
      t("ja", "imageMenu.copyPath"),
    ]);

    expect(resolveRevealInFolderLabel("ja", "win32")).toBe(t("ja", "imageMenu.revealInExplorer"));
    expect(resolveRevealInFolderLabel("en", "win32")).toBe(t("en", "imageMenu.revealInExplorer"));
    expect(resolveRevealInFolderLabel("en", "linux")).toBe(t("en", "imageMenu.revealInFolder"));

    const enRemoteTarget = normalizeImageContextMenuTarget({
      src: "https://example.com/graph.png",
    });
    const enRemoteItems = buildImageContextMenuItems("en", enRemoteTarget, { platform: "darwin" });
    expect(enRemoteItems.map((i) => i.id)).toEqual([
      "copy-image",
      "save-image-as",
      "open-in-default-app",
      "copy-path-or-url",
    ]);
    for (const item of enRemoteItems) {
      expect(JAPANESE_CHAR_RE.test(item.label)).toBe(false);
    }

    const dataTarget = normalizeImageContextMenuTarget({ src: TINY_PNG_DATA_URL });
    const dataItems = buildImageContextMenuItems("ja", dataTarget);
    expect(dataItems.map((i) => i.id)).toEqual(["copy-image", "save-image-as"]);
  });

  it("intercepts contextmenu events on valid images and ignores empty sources", () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onImageContextMenu = vi.fn();

    const handled = handleImageElementContextMenu(
      { clientX: 240, clientY: 180, preventDefault, stopPropagation },
      {
        src: "conductor-media://local/image?path=%2Ftmp%2Fplot.png",
        filePath: "/tmp/plot.png",
        label: "Plot",
        onImageContextMenu,
      },
    );
    expect(handled.handled).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onImageContextMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        x: 240,
        y: 180,
        filePath: "/tmp/plot.png",
        label: "Plot",
      }),
    );

    const emptyPrevent = vi.fn();
    const emptyMenu = vi.fn();
    const ignored = handleImageElementContextMenu(
      { clientX: 10, clientY: 10, preventDefault: emptyPrevent },
      { src: null, filePath: null, onImageContextMenu: emptyMenu },
    );
    expect(ignored.handled).toBe(false);
    expect(emptyPrevent).not.toHaveBeenCalled();
    expect(emptyMenu).not.toHaveBeenCalled();
  });

  it("renders ImageContextMenuPopup cleanly in ja and en locales", () => {
    const target = normalizeImageContextMenuTarget({
      filePath: "/Users/dev/plots/forecast.png",
      src: "conductor-media://local/image?path=%2FUsers%2Fdev%2Fplots%2Fforecast.png",
      label: "Forecast",
    });

    const jaHtml = renderToStaticMarkup(
      <ImageContextMenuPopup
        target={target}
        x={300}
        y={220}
        locale="ja"
        platform="darwin"
        onSelectAction={() => {}}
        onClose={() => {}}
      />,
    );
    expect(jaHtml).toContain('data-testid="image-context-menu"');
    expect(jaHtml).toContain('data-testid="image-context-menu-copy-image"');
    expect(jaHtml).toContain('data-testid="image-context-menu-save-as"');
    expect(jaHtml).toContain('data-testid="image-context-menu-reveal-in-finder"');
    expect(jaHtml).toContain('data-testid="image-context-menu-open-default"');
    expect(jaHtml).toContain('data-testid="image-context-menu-copy-path"');
    expect(jaHtml).toContain("画像をコピー");
    expect(jaHtml).toContain("名前を付けて保存...");
    expect(jaHtml).toContain("Finder で表示");
    expect(jaHtml).toContain("既定のアプリで開く");
    expect(jaHtml).toContain("パスをコピー");

    const enHtml = renderToStaticMarkup(
      <ImageContextMenuPopup
        target={target}
        x={300}
        y={220}
        locale="en"
        platform="darwin"
        onSelectAction={() => {}}
        onClose={() => {}}
      />,
    );
    expect(JAPANESE_CHAR_RE.test(enHtml)).toBe(false);
    expect(enHtml).toContain("Copy Image");
    expect(enHtml).toContain("Save Image As...");
    expect(enHtml).toContain("Reveal in Finder");
    expect(enHtml).toContain("Open in Default App");
    expect(enHtml).toContain("Copy Path");
  });

  it("renders ImageLightboxModal, ImageViewerPane, and MarkdownView inside ImageContextMenuProvider without errors", () => {
    const tab: ImageViewerTab = {
      id: "img-1",
      label: "Architecture Diagram",
      fileName: "architecture.png",
      src: TINY_PNG_DATA_URL,
      imagePath: "/Users/dev/docs/architecture.png",
      isLoading: false,
      error: null,
    };

    const html = renderToStaticMarkup(
      <ImageContextMenuProvider locale="ja" onRevealInFinder={() => {}}>
        <ImageLightboxModal
          image={tab}
          locale="ja"
          onClose={() => {}}
          onOpenInRightPane={() => {}}
        />
        <ImageViewerPane
          activeTab={tab}
          locale="ja"
          onCloseActiveTab={() => {}}
          onRetryLoadTab={() => {}}
          onImageLoadError={() => {}}
          onOpenUrl={() => {}}
          onRevealInFinder={() => {}}
        />
        <MarkdownView
          content={"![Chart](https://example.com/chart.png)"}
          locale="ja"
          onOpenUrl={() => {}}
        />
      </ImageContextMenuProvider>,
    );

    expect(html).toContain('data-testid="image-lightbox-img"');
    expect(html).toContain('data-testid="image-viewer-img"');
    expect(html).toContain('data-testid="markdown-image"');
  });
});
