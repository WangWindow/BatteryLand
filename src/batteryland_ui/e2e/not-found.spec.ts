import { expect, test } from "@playwright/test"

test("unknown addresses render the 404 page with a way back", async ({ page }) => {
  await page.goto("/definitely-not-a-page")
  await expect(page.getByRole("heading", { name: "页面不存在" })).toBeVisible()
  await expect(page.getByText("这个地址没有对应的页面。")).toBeVisible()
  await expect(page).toHaveTitle("页面不存在 · BatteryLand")

  await page.getByRole("link", { name: "返回数据页" }).click()
  await expect(page).toHaveURL(/\/data$/)
  await expect(page).toHaveTitle("电池与数据集 · BatteryLand")
})
