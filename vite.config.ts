import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  root: path.resolve(__dirname),
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    target: "chrome136",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) {
            return "react-vendor";
          }
          if (id.includes("/lucide-react/")) {
            return "lucide-vendor";
          }
          if (id.includes("/@xterm/")) {
            return "xterm-vendor";
          }
          if (
            id.includes("/react-markdown/") ||
            id.includes("/remark-") ||
            id.includes("/rehype-") ||
            id.includes("/unified/") ||
            id.includes("/mdast-") ||
            id.includes("/hast-") ||
            id.includes("/micromark")
          ) {
            return "markdown-vendor";
          }
          if (id.includes("/qrcode/")) {
            return "qrcode-vendor";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5179,
    strictPort: true,
  },
});
