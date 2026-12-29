import { expect, test } from "@playwright/test";
import { ADMIN_ID, ADMIN_PASSWORD, login, provisionAndLogin } from "./auth.mjs";
import { setAccountPrefs } from "./account-prefs.mjs";

test("the default Agent's workbench is removable, hideable and reinstallable", async ({
  page,
  browser,
}) => {
  await login(page.request, ADMIN_ID, ADMIN_PASSWORD);
  await setAccountPrefs(page.request, { lang: "en" });
  const project = "/api/projects/default_project";
  const agent = (id) => project + "/agents/" + id;
  // This build ships no preinstalled workbench on the default Agent, so the plugin that owns
  // the Benchmark is installed here first; the case is about the workbench's lifecycle.
  const seeded = await page.request.post(agent("default_agent") + "/plugins", {
    data: { names: ["rsi-workbench"] },
  });
  expect(seeded.status(), await seeded.text()).toBe(201);
  const base = agent("default_agent") + "/workbenches/benchmark";
  const workbenches = async (id) =>
    (await (await page.request.get(agent(id) + "/workbenches")).json()).workbenches.map(
      (w) => w.id,
    );
  expect(await workbenches("default_agent")).toContain("benchmark");
  expect(await workbenches("system_agent")).not.toContain("benchmark");
  const created = await page.request.post(project + "/agents", {
    data: { agentId: "presetordinary", name: "Ordinary agent" },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  expect(await workbenches("presetordinary")).toEqual([]);
  // The workbench's own page, drawn in its frame by the rsi-workbench package.
  const app = (on) => on.frameLocator("iframe[src*='/workbenches/benchmark/ui/']:visible");
  const heading = (on) => app(on).getByRole("heading", { name: "Self-Evolution Workbench" });
  await page.goto("/apps");
  const tile = page.locator('li[data-app="default_agent/benchmark"] > button');
  await expect(tile).toBeVisible();
  await expect(page.locator('li[data-app="system_agent/benchmark"]')).toHaveCount(0);
  await tile.click();
  await expect(heading(page)).toBeVisible();
  // The Evaluation Center's old address leads into the same window, at the Benchmark it names.
  await page.goto("/benchmark/example-benchmark");
  await expect(page).toHaveURL(/\/apps\?app=default_agent%2Fbenchmark&at=%2Fexample-benchmark/);
  await expect(app(page).getByRole("button", { name: "Back to list" })).toBeVisible();
  await expect(app(page).getByRole("heading", { name: "Example Benchmark" })).toBeVisible();
  await page.goto("/app/default_project/default_agent/benchmark");
  await expect(heading(page)).toBeVisible();
  await page.getByRole("button", { name: /More.*Self-Evolution Workbench/ }).click();
  await expect(page.getByRole("menuitem", { name: /Version history/i })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Remove/i })).toBeVisible();
  await page.keyboard.press("Escape");
  expect((await page.request.put(base + "/enabled", { data: { enabled: false } })).ok()).toBe(true);
  await page.goto("/apps");
  await expect(tile).toHaveCount(0);
  expect((await page.request.put(base + "/enabled", { data: { enabled: true } })).ok()).toBe(true);
  await page.reload();
  await expect(tile).toBeVisible();
  const member = await browser.newContext();
  try {
    const userId = "presetteammate";
    await provisionAndLogin(member.request, userId, "password123");
    const list = agent("default_agent") + "/workbenches";
    expect([403, 404]).toContain((await member.request.get(list)).status());
    const joined = await page.request.post(project + "/members", { data: { userId } });
    expect(joined.status(), await joined.text()).toBe(201);
    await setAccountPrefs(member.request, { lang: "en" });
    const memberPage = await member.newPage();
    await memberPage.goto("/app/default_project/default_agent/benchmark");
    await expect(heading(memberPage)).toBeVisible();

    const target = base;
    const history = await member.request.get(target + "/history");
    expect(history.status()).toBe(200);
    expect((await history.json()).versions.length).toBeGreaterThan(0);
    expect((await member.request.delete(target)).status()).toBe(204);
    expect((await member.request.get(target + "/manifest.webmanifest")).status()).toBe(404);
    await page.reload();
    await expect(tile).toHaveCount(0);

    // Reinstalling the plugin puts the same tab back.
    const installed = await member.request.post(agent("default_agent") + "/plugins", {
      data: { names: ["rsi-workbench"] },
    });
    expect(installed.status(), await installed.text()).toBe(201);
    expect((await member.request.get(target + "/manifest.webmanifest")).status()).toBe(200);
    await page.reload();
    await expect(tile).toBeVisible();
  } finally {
    await member.close();
  }
});

test("the System Agent's card and overview describe its own apps in both languages", async ({
  page,
}) => {
  await provisionAndLogin(page.request, "presetdescriptions", "password123");
  for (const [lang, systemApp, evaluation] of [
    ["en", "Cost Center", "Self-Evolution Workbench"],
    ["zh", "成本中心", "自进化工作台"],
  ]) {
    await setAccountPrefs(page.request, { lang });
    for (const path of ["/agents", "/agents/system_agent"]) {
      await page.goto(path);
      const description = page.getByRole("main").getByText(systemApp, { exact: false });
      await expect(description).toBeVisible();
      await expect(description).not.toContainText(evaluation);
    }
  }
});
