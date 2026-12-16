import { defineConfig } from "vite";
import { defaultTheme } from "./src/theme/default";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  server: {
    proxy: {
      "/api/v1": `http://127.0.0.1:${process.env.SOLVEMATE_CONTENT_PORT ?? 8000}`,
      "/local-api": {
        target: `http://127.0.0.1:${process.env.SOLVEMATE_LOCAL_PORT ?? 8765}`,
        ws: true,
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      // 桌面安装版由应用程序更新，不能同时注册浏览器 Service Worker。
      disable: process.env.VITE_DESKTOP === "1",
      registerType: "prompt",
      // 注册、检测与重载由应用统一控制，避免生成脚本重复注册。
      injectRegister: false,
      includeAssets: [
        "logo.png",
        "icon-192.png",
        "icon-512.png",
        "LICENSE.txt",
        "third-party-licenses.txt",
      ],
      manifest: {
        name: "SolveMate",
        short_name: "SolveMate",
        description: "教材与题目阅读、本地笔记和学习对话。",
        lang: "zh-CN",
        start_url: "/",
        scope: "/",
        display: "standalone",
        theme_color: defaultTheme.colors.light.accent,
        background_color: defaultTheme.colors.light.background,
        icons: [
          {
            src: "icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
        ],
      },
      workbox: {
        // 用户确认启用后由新版接管页面，再由当前窗口决定是否刷新。
        clientsClaim: true,
        // 阅读资源及公式字体随应用缓存，离线启动不依赖外部字体服务。
        globPatterns: [
          "**/*.{js,mjs,css,html,svg,png,jpg,pdf,woff,woff2,ttf,wasm}",
        ],
        // PDFium 的 WebAssembly 与其它应用资源一起预缓存。
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: "index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/local-api\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    outDir: process.env.SOLVEMATE_WEB_OUT_DIR ?? "dist",
    emptyOutDir: process.env.VITE_DESKTOP === "1" ? true : undefined,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /node_modules\/(react|react-dom|scheduler)\//,
              priority: 30,
            },
            { name: "math", test: /node_modules\/katex\//, priority: 20 },
            {
              name: "ui",
              test: /node_modules\/(@radix-ui|radix-ui|lucide-react)\//,
              priority: 20,
            },
            { name: "storage", test: /node_modules\/dexie\//, priority: 20 },
          ],
        },
      },
    },
  },
});
