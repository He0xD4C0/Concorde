import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { cliSha256, stageCli } from "./cli-stage"
import { stageName } from "./cli-version"

const sandboxFiles = process.platform === "win32"
  ? ["wxc-exec.exe", "mxc_ffi.dll"]
  : process.platform === "linux" ? ["lxc-exec", "libmxc_ffi.so"] : []

test("reuses matching Core bytes, repairs incomplete stages, and stages same-version replacements separately", async () => {
  const root = await mkdtemp(join(tmpdir(), "concorde-stage-test-"))
  const bundled = join(root, "resources")
  const source = join(bundled, "core")
  const target = (digest: string) => join(root, "cli", stageName("0.1.3", process.arch, digest), "core")
  try {
    await mkdir(join(bundled, "sandbox"), { recursive: true })
    for (const file of sandboxFiles) await writeFile(join(bundled, "sandbox", file), file)
    await writeFile(source, "first")
    const first = await cliSha256(source)
    expect(await stageCli(source, target(first), first)).toBe(false)
    expect(await stageCli(source, target(first), first)).toBe(true)

    for (const file of sandboxFiles) {
      const cached = join(dirname(target(first)), "sandbox", file)
      await rm(cached)
      expect(await stageCli(source, target(first), first)).toBe(true)
      expect(await readFile(cached, "utf8")).toBe(file)

      await writeFile(cached, "")
      expect(await stageCli(source, target(first), first)).toBe(true)
      expect(await readFile(cached, "utf8")).toBe(file)
    }

    await writeFile(target(first), "stale")
    expect(await stageCli(source, target(first), first)).toBe(false)
    expect(await cliSha256(target(first))).toBe(first)

    await writeFile(source, "newer")
    const newer = await cliSha256(source)
    expect(await stageCli(source, target(newer), newer)).toBe(false)
    expect(await cliSha256(target(first))).toBe(first)
    expect(await cliSha256(target(newer))).toBe(newer)
    for (const file of sandboxFiles)
      expect(await readFile(join(dirname(target(newer)), "sandbox", file), "utf8")).toBe(file)

    await writeFile(target(newer), "stale")
    await writeFile(source, "wrong")
    await expect(stageCli(source, target(newer), newer)).rejects.toThrow("Core checksum does not match")
    expect(await readFile(target(newer), "utf8")).toBe("stale")
    expect((await readdir(dirname(target(newer)))).some((entry) => entry.startsWith(".stage-"))).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
