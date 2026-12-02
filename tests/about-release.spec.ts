import { expect, test } from "@playwright/test";
import { version } from "../package.json";

const releaseApi = "https://api.github.com/repos/IThuanghuaming/MNotes/releases/latest";
const releasePage = "https://github.com/IThuanghuaming/MNotes/releases/tag/";

test.beforeEach(async ({ page }) => {
  await page.route("**/supporters.json*", route => route.fulfill({ json: { supporters: [] } }));
});

test("网页版检查更新时显示进度，断网后可以重试并识别当前构建", async ({ page }) => {
  let finishCheck!: () => void;
  const pending = new Promise<void>(resolve => { finishCheck = resolve; });
  await page.route(releaseApi, async route => {
    await pending;
    await route.abort("internetdisconnected");
  }, { times: 1 });

  await page.goto("/settings");
  await page.getByRole("button", { name: "关于", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开数据目录" })).toHaveCount(0);
  const check = page.getByRole("button", { name: "检查更新", exact: true });
  await check.click();
  try {
    await expect(page.getByRole("button", { name: /正在检查/ })).toBeDisabled();
  } finally {
    finishCheck();
  }
  await expect(page.getByText("检查失败，可重试", { exact: false })).toBeVisible();

  await page.route(releaseApi, route => route.fulfill({ json: {
    tag_name: "v" + version, html_url: releasePage + "v" + version, draft: false, prerelease: false,
  } }));
  await check.click();
  await expect(page.getByText("已是最新版", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "查看更新" })).toHaveCount(0);
});

test("用桌面实际版本比较 v0.10.0 和 0.9.0，并打开对应的发布页", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "mnotesDesktop", { value: {
      platform: "win32",
      getInfo: async () => ({ version: "0.9.0", dataDir: "test-library", updateUnavailable: null }),
      onBeforeClose: () => () => {},
    } });
  });
  await page.route(releaseApi, route => route.fulfill({ json: {
    tag_name: "v0.10.0", html_url: releasePage + "v0.10.0", draft: false, prerelease: false,
  } }));
  await page.goto("/settings?tab=about");
  await expect(page.getByText(/0\.9\.0/)).toBeVisible();
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(page.getByText(/发现新版本/)).toBeVisible();
  await expect(page.getByText(/0\.10\.0/)).toBeVisible();
  const link = page.getByRole("link", { name: "查看更新" });
  const pageUrl = releasePage + "v0.10.0";
  await page.context().route(pageUrl, route => route.fulfill({ contentType: "text/html", body: "Release v0.10.0" }));
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await expect(popup).toHaveURL(pageUrl);
});

test("仓库尚未发布正式版时单独提示", async ({ page }) => {
  await page.route(releaseApi, route => route.fulfill({ status: 404, json: { message: "Not Found" } }));
  await page.goto("/settings?tab=about");
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(page.getByText(/仓库暂无正式版/)).toBeVisible();
  await expect(page.getByRole("link", { name: "查看更新" })).toHaveCount(0);
});

test("备份区只在成功后显示提示，默认与支持作者卡片保持标准间距", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "mnotesDesktop", { value: {
      platform: "win32",
      getInfo: async () => ({ version: "0.1.0", dataDir: "test-library", updateUnavailable: null }),
      onBeforeClose: () => () => {},
      backupLibrary: async () => "test-library/backups/test.sqlite",
    } });
  });
  await page.goto("/settings?tab=about");
  const region = page.getByRole("region", { name: "数据与备份" });
  await expect(region.getByRole("heading")).toHaveCount(0);
  await expect(region.getByRole("status")).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const gap = await page.locator(".about-page").evaluate(el => {
      const bottom = el.querySelector(".data-actions")!.getBoundingClientRect().bottom;
      const top = el.querySelector(".about-community")!.getBoundingClientRect().top;
      return { actual: top - bottom, expected: parseFloat(getComputedStyle(el).rowGap) };
    });
    expect(gap.actual).toBeCloseTo(gap.expected);
  }
  await region.getByRole("button", { name: "立即备份" }).click();
  await expect(region.getByRole("status")).toContainText("已备份到 test-library/backups/test.sqlite");
});
