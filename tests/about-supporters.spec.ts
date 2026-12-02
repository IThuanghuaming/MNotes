import { expect, test, type Page } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const publicFile = /^https:\/\/api\.github\.com\/repos\/IThuanghuaming\/MNotes\/contents\/supporters\.json(?:\?|$)/;
const wall = (page: Page) => page.getByRole("region", { name: "公开感谢名单" });

async function reenterAbout(page: Page) {
  const tabs = page.getByRole("group", { name: "设置分类" });
  await tabs.getByRole("button", { name: "个人资料" }).click();
  await expect(page.getByRole("region", { name: "个人资料" })).toBeVisible();
  await tabs.getByRole("button", { name: "关于" }).click();
}

test("两个独立客户端重新进入关于页读取同一份更新后的名单，断网保留上次结果", async ({ browser, baseURL, request }) => {
  const supporters = Array.from({ length: 6 }, (_, i) => ({ id: String(i), nickname: `公开昵称${i}` }));
  supporters.push({ ...supporters[0], nickname: "重复条目的旧昵称" });
  const fixture = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ supporters }));
  });
  await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}/supporters.json`;
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  try {
    const pages = await Promise.all(contexts.map(async context => {
      await context.route(publicFile, async route => route.fulfill({ response: await request.get(url) }));
      const page = await context.newPage();
      await page.goto("/settings?tab=about");
      await expect(wall(page)).toContainText("6 位公开署名");
      await page.getByRole("button", { name: "支持作者" }).click();
      await expect(page.getByRole("img", { name: "微信收款码" })).toBeVisible();
      await page.getByRole("button", { name: "支付宝", exact: true }).click();
      await expect(page.getByRole("img", { name: "支付宝收款码" })).toBeVisible();
      await page.getByRole("button", { name: "完成" }).click();
      await expect(wall(page).getByText("公开昵称5", { exact: true })).toHaveCount(0);
      await wall(page).getByRole("button", { name: "查看全部" }).click();
      await expect(wall(page).getByText("公开昵称5", { exact: true })).toBeVisible();
      await expect(wall(page)).not.toContainText("重复条目的旧昵称");
      return page;
    }));

    supporters.unshift({ id: "new", nickname: "新加入的支持者" });
    for (const page of pages) {
      await reenterAbout(page);
      await expect(wall(page)).toContainText("7 位公开署名");
      await expect(wall(page).getByText("新加入的支持者", { exact: true })).toBeVisible();
    }
    for (const page of pages) {
      await page.route(publicFile, route => route.abort("internetdisconnected"));
      await reenterAbout(page);
      await expect(wall(page)).toContainText("当前显示上次成功加载的名单");
      await expect(wall(page)).toContainText("新加入的支持者");
    }
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

test("首次加载失败和实际空名单分别展示", async ({ page }) => {
  await page.route(publicFile, route => route.abort("internetdisconnected"));
  await page.goto("/settings?tab=about");
  await expect(wall(page)).toContainText("名单暂时无法加载");
  await expect(wall(page)).not.toContainText("0 位公开署名");
  await page.route(publicFile, route => route.fulfill({ json: { supporters: [] } }));
  await reenterAbout(page);
  await expect(wall(page)).toContainText("0 位公开署名");
  await expect(wall(page)).toContainText("暂无公开署名的支持者");
});
