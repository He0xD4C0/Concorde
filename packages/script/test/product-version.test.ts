import { expect, test } from "bun:test"
import { productVersion } from "../../../script/product-version"

test("uses the product version file when the release has no override", async () => {
  const release = Bun.file(new URL("../../../packaging/VERSION", import.meta.url))
  expect(await productVersion({})).toBe((await release.text()).trim())
})

test.each([
  { OPENCODE_VERSION: "0.2.0-rc.1" },
  { CONCORDE_CORE_VERSION: "0.2.0-rc.1" },
  { CONCORDE_DESKTOP_VERSION: "0.2.0-rc.1", CONCORDE_CORE_VERSION: "0.2.0-rc.1" },
])("accepts a consistent version override %o", async (env) => {
  expect(await productVersion(env)).toBe("0.2.0-rc.1")
})

test("rejects conflicting overrides and invalid version paths", async () => {
  await expect(productVersion({ OPENCODE_VERSION: "0.2.0", CONCORDE_CORE_VERSION: "0.1.3" })).rejects.toThrow(
    "Conflicting release versions",
  )
  await expect(productVersion({ OPENCODE_VERSION: "../0.1.3" })).rejects.toThrow("Invalid product version")
})
