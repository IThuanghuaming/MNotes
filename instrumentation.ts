export async function register() {
  // 桌面版校验导入快照的迁移结果时跳过回收站清理，避免清理改动待核对的记录。
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build" &&
      process.env.MNOTES_SKIP_TRASH_CLEANUP !== "1") {
    const { scheduleTrashCleanup } = await import("./lib/db");
    scheduleTrashCleanup();
  }
}
