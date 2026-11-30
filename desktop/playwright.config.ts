import { defineConfig } from "@playwright/test";

// 桌面版验收测试：直接启动 Electron（暂存目录、打包目录或已安装的程序），每个用例使用独立的临时数据目录。
export default defineConfig({
  testDir: "./tests",
  outputDir: "./.cache/test-results",
  timeout: 120_000,
  workers: 1,
  reporter: "line",
});
