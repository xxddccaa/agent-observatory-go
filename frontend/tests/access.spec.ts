import { expect, test } from "@playwright/test";
import { openDashboard } from "./util";

test("the dashboard opens directly, without a login page", async ({ page }) => {
  await openDashboard(page);
  await expect(page.getByRole("button", { name: /sign out/i })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Primary" });
  for (const label of ["History", "Projects", "Insights", "System"]) {
    await expect(nav.getByRole("link", { name: label })).toBeVisible();
  }
});

test("the login page no longer exists", async ({ page }) => {
  await page.goto("/login");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
});

test("settings shows local image export preferences without account controls", async ({ page }) => {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Image Export Privacy" })).toBeVisible();
  for (const label of ["Show model in exported images", "Show user prompts", "Path display mode"]) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /sign out|log in|log out/i })).toHaveCount(0);
});

test("cross-origin writes and foreign hosts are refused", async ({ request }) => {
  const crossOrigin = await request.post("/api/sessions", {
    data: {},
    headers: { Origin: "http://attacker.example" },
  });
  expect(crossOrigin.status()).toBe(403);
  expect((await crossOrigin.json()).error.code).toBe("cross_origin_refused");

  const foreignHost = await request.get("/api/health/live", {
    headers: { Host: "attacker.example" },
  });
  expect(foreignHost.status()).toBe(403);
  expect((await foreignHost.json()).error.code).toBe("host_not_allowed");
});
