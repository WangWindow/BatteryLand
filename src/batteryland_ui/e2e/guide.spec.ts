import { expect, type Page, test } from "@playwright/test"

const rail = (page: Page) => page.locator('nav[aria-label="指南页面"]')
const pager = (page: Page) => page.locator('nav[aria-label="指南翻页"]')

test("redirects /guide to the first page and marks it in the rail", async ({ page }) => {
  await page.goto("/guide")
  await expect(page).toHaveURL("/guide/start")
  await expect(page.getByRole("heading", { level: 1, name: "快速开始" })).toBeVisible()
  await expect(page).toHaveTitle("快速开始 · BatteryLand")
  await expect(rail(page).getByRole("link", { name: "快速开始" })).toHaveAttribute("aria-current", "page")
  await expect(rail(page).getByText("实验与资产")).toBeVisible()
  await expect(pager(page).getByText("第 1 / 11 页")).toBeVisible()
})

test("lands the legacy dataset anchor on /guide/data", async ({ page }) => {
  await page.goto("/guide#电池与数据集")
  await expect(page).toHaveURL("/guide/data")
  await expect(page.getByRole("heading", { level: 1, name: "电池与数据集" })).toBeVisible()
})

test("the pager moves between pages and stops at the ends", async ({ page }) => {
  await page.goto("/guide/start")
  await pager(page).getByRole("link", { name: "电池与数据集" }).click()
  await expect(page).toHaveURL("/guide/data")
  await expect(pager(page).getByText("第 2 / 11 页")).toBeVisible()

  await page.goto("/guide/analysis")
  await expect(page.getByRole("heading", { level: 1, name: "分析工具" })).toBeVisible()
  await pager(page).getByRole("link", { name: "调度与资源 · 操作日志" }).click()
  await expect(page).toHaveURL("/guide/runtime")
  await expect(pager(page).getByText("第 10 / 11 页")).toBeVisible()
})

test("shows the contents column at 1440px and hides it at 1024px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/guide/datasets")
  const toc = page.locator('nav[aria-label="本页目录"]')
  await expect(toc).toBeVisible()
  await expect(toc.getByRole("link", { name: "联邦划分" })).toBeVisible()

  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(toc).toBeHidden()
  await expect(rail(page)).toBeVisible()
})

test("below 1024px the rail becomes a page select", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await page.goto("/guide/start")
  await expect(rail(page)).toBeHidden()
  const select = page.getByRole("combobox", { name: "指南页面" })
  await expect(select).toBeVisible()
  await select.selectOption("battery")
  await expect(page).toHaveURL("/guide/battery")
  await expect(page.getByRole("heading", { level: 1, name: "电池详情" })).toBeVisible()
  await expect(select).toHaveValue("battery")
})

test("unknown slugs render the 404 page", async ({ page }) => {
  await page.goto("/guide/definitely-not-a-page")
  await expect(page.getByRole("heading", { name: "页面不存在" })).toBeVisible()
  await expect(page).toHaveTitle("页面不存在 · BatteryLand")
})
