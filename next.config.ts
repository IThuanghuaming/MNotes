import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

// 桌面版构建（npm run desktop:build）输出到独立目录并生成 standalone，网页版默认仍使用 .next。
const desktopBuild = process.env.MNOTES_DESKTOP_BUILD === "1";

const config: NextConfig = {
  distDir: process.env.MNOTES_DIST_DIR || ".next",
  ...(desktopBuild ? { output: "standalone" as const } : {}),
  allowedDevOrigins: desktopBuild ? [] : Object.values(networkInterfaces()).flatMap(addresses =>
    (addresses ?? []).filter(address => address.family === "IPv4").map(address => address.address),
  ),
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: [
    "better-sqlite3",
    "jsdom",
    "mammoth",
    "word-extractor",
    "xlsx",
    "unpdf",
    "docx",
    "playwright-core",
    "sharp",
  ],
};

export default config;
