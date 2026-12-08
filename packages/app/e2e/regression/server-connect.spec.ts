import { expect, test } from "@playwright/test"
import { mockWorkspace } from "../utils/workspace"

test("shows the connection form when the only server requires credentials", async ({ page }) => {
  await mockWorkspace(page, { name: "Signed out", sessions: [] })
  await page.route("**/api/info", (route) =>
    route.fulfill({
      status: 401,
      headers: { "access-control-allow-origin": "*" },
      json: { _tag: "UnauthorizedError", message: "Authentication required" },
    }),
  )
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Connect to a server" })).toBeVisible()
  await page.getByRole("button", { name: "Use password" }).click()
  await expect(page.getByLabel("Password", { exact: true })).toBeEditable()
})
