import { describe, expect, test } from "bun:test"
import { consoleReturnWindow } from "./deep-link"

describe("Console return deep links", () => {
  test("reads the originating Desktop window", () => {
    expect(consoleReturnWindow("concorde://console/authorized?window=window-a")).toBe("window-a")
    expect(consoleReturnWindow("concorde://console/authorized?window=window%20b")).toBe("window b")
  })

  test("rejects unrelated and malformed links", () => {
    expect(consoleReturnWindow("concorde://console/other?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("concorde://other/authorized?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("https://console/authorized?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("not a url")).toBeUndefined()
    expect(consoleReturnWindow("concorde://console/authorized")).toBeUndefined()
  })
})
