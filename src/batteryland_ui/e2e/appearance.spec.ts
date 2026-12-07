import { expect, test } from "@playwright/test"

test("外观 offers 跟随系统 and returns to it after an explicit choice", async ({ page }) => {
  const root = page.locator('[data-component="ThemeProvider"]')
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/data")
  await expect(root).toHaveAttribute("data-color-mode", "dark")

  // 跟随系统 clears the explicit choice and tracks prefers-color-scheme again.
  await page.getByRole("button", { name: "外观" }).click()
  await page.getByRole("menuitem", { name: "跟随系统" }).click()
  await expect(root).toHaveAttribute("data-color-mode", "dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(root).toHaveAttribute("data-color-mode", "light")

  // An explicit theme survives system changes until 跟随系统 is chosen again.
  await page.getByRole("button", { name: "外观" }).click()
  await page.getByRole("menuitem", { name: "深色主题" }).click()
  await expect(root).toHaveAttribute("data-color-mode", "dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(root).toHaveAttribute("data-color-mode", "dark")

  await page.getByRole("button", { name: "外观" }).click()
  await page.getByRole("menuitem", { name: "跟随系统" }).click()
  await expect(root).toHaveAttribute("data-color-mode", "light")
})
