import { expect, test } from "@playwright/test"
import { SERVER } from "../utils/app"
import { expectAppVisible } from "../utils/waits"
import { mockWorkspace } from "../utils/workspace"

test("an upgrade with legacy release notes enabled makes no upstream request", async ({ page }) => {
  const requests: string[] = []
  await page.route("https://opencode.ai/changelog.json", (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  await mockWorkspace(page, {
    name: "Upgrade",
    sessions: [],
    seed: {
      storage: { "highlights.v1": { version: "1.9.1" } },
      settings: { general: { releaseNotes: true } },
    },
  })
  await page.goto("/")
  const settings = page.getByRole("button", { name: "Settings", exact: true })
  await expectAppVisible(settings)
  await settings.click()
  const screen = page.getByTestId("settings-screen")
  await expect(screen).toBeVisible()
  await expect(screen.locator("#settings-release-notes")).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(requests).toEqual([])
})

test("a rejected update check shows one failure title without repeating it as a description", async ({ page }) => {
  await mockWorkspace(page, { name: "UpdateCheck", sessions: [] })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", updater: "" })}`,
  )
  const settings = page.getByTestId("settings-screen")
  const check = settings.getByRole("button", { name: "Check now", exact: true })
  await expect(check).toBeEnabled()
  await check.click()
  await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(1)
  await expect(page.getByText("You're up to date", { exact: true })).toHaveCount(0)
})
