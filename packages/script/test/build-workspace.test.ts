import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { buildKey, fileInfo, root, withBuild } from "../../../script/build-workspace"

async function publicationDirectory(prefix: string) {
  // These fixtures reconstruct part of the publication journal on the checkout volume.
  const parent = path.join(root, ".cache")
  await mkdir(parent, { recursive: true })
  return mkdtemp(path.join(parent, prefix))
}

test("a failed build keeps the existing artifacts and a successful retry clears its work", async () => {
  const directory = await publicationDirectory("concorde-build-test-")
  const key = buildKey("test", directory)
  const job = path.join(root, ".cache", "build", key)
  const destination = path.join(directory, "artifact")
  const unrelated = path.join(directory, "other")
  try {
    await writeFile(destination, "good")
    await writeFile(unrelated, "other")
    await expect(
      withBuild(key, [destination, unrelated], async (stage, publish) => {
        const source = path.join(stage, "artifact")
        await writeFile(source, "candidate")
        await publish([
          { source, destination },
          { source: path.join(stage, "missing"), destination: unrelated },
        ])
      }),
    ).rejects.toThrow()
    expect(await readFile(destination, "utf8")).toBe("good")
    expect(await readFile(unrelated, "utf8")).toBe("other")
    expect(await readFile(path.join(job, "failed", "artifact"), "utf8")).toBe("candidate")
    await withBuild(key, [destination], async (stage, publish) => {
      const source = path.join(stage, "artifact")
      await writeFile(source, "new")
      await publish([{ source, destination }])
    })
    expect(await readFile(destination, "utf8")).toBe("new")
    expect(await fileInfo(job)).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(job, { recursive: true, force: true })
  }
})

test("interrupted publication recovers before either queued build can read its output", async () => {
  const directory = await publicationDirectory("concorde-interrupted-")
  const key = buildKey("test", directory)
  const job = path.join(root, ".cache", "build", key)
  const stage = path.join(job, "active")
  const source = path.join(stage, "artifact")
  const destination = path.join(directory, "artifact")
  try {
    await mkdir(path.join(stage, ".previous"), { recursive: true })
    await writeFile(path.join(stage, ".previous", "0"), "old")
    await writeFile(source, "interrupted")
    await writeFile(path.join(stage, ".publish.json"), JSON.stringify([{ source, destination, hadDestination: true }]))
    await rename(source, destination)
    let release!: () => void
    let entered!: () => void
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = withBuild(key, [destination], async (stage, publish) => {
      expect(await readFile(destination, "utf8")).toBe("old")
      entered()
      await hold
      const source = path.join(stage, "first")
      await writeFile(source, "first")
      await publish([{ source, destination }])
    })
    await Promise.race([first, ready])
    let secondEntered = false
    const second = withBuild(key, [destination], async () => {
      secondEntered = true
      expect(await readFile(destination, "utf8")).toBe("first")
    })
    await Bun.sleep(150)
    const queued = !secondEntered
    release()
    await Promise.all([first, second])
    expect(queued).toBe(true)
    expect(secondEntered).toBe(true)
    expect(await fileInfo(job)).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(job, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "win32")("rolls back the first artifact when Windows refuses the second replacement", async () => {
  const parent = process.env.CONCORDE_TEST_PUBLICATION_ROOT ?? tmpdir()
  const directory = await mkdtemp(path.join(parent, "concorde-pair-publish-"))
  const key = buildKey("test", directory)
  const first = path.join(directory, "core.zip")
  const second = path.join(directory, "installer.exe")
  const script = path.join(directory, "hold.ps1")
  try {
    await Promise.all([writeFile(first, "old core"), writeFile(second, "old installer")])
    await writeFile(script, [
      "param([string] $File)",
      "$ErrorActionPreference = 'Stop'",
      "$stream = [IO.File]::Open($File, 'Open', 'Read', 'Read')",
      "try { [Console]::WriteLine('ready'); $null = [Console]::ReadLine() } finally { $stream.Dispose() }",
    ].join("\r\n"))
    const holder = Bun.spawn(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, second], {
      stdin: "pipe", stdout: "pipe", stderr: "inherit",
    })
    const reader = holder.stdout.getReader()
    const build = () => withBuild(key, [first, second], async (stage, publish) => {
      const zip = path.join(stage, "core.zip")
      const installer = path.join(stage, "installer.exe")
      await Promise.all([writeFile(zip, "new core"), writeFile(installer, "new installer")])
      await publish([{ source: zip, destination: first }, { source: installer, destination: second }])
    })
    try {
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("ready")
      await expect(build()).rejects.toThrow(/rename/i)
      expect(await readFile(first, "utf8")).toBe("old core")
      expect(await readFile(second, "utf8")).toBe("old installer")
    } finally {
      reader.releaseLock()
      holder.stdin.end()
      await holder.exited
    }
    await build()
    expect(await readFile(first, "utf8")).toBe("new core")
    expect(await readFile(second, "utf8")).toBe("new installer")
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(path.join(root, ".cache", "build", key), { recursive: true, force: true })
  }
})

test("publication refuses a linked output directory", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "concorde-link-"))
  const key = buildKey("test", directory)
  const real = path.join(directory, "real")
  const linked = path.join(directory, "linked")
  try {
    await mkdir(real)
    await symlink(real, linked, process.platform === "win32" ? "junction" : "dir")
    await writeFile(path.join(real, "artifact"), "user data")
    const destination = path.join(linked, "artifact")
    await expect(
      withBuild(key, [destination], async (stage, publish) => {
        const source = path.join(stage, "artifact")
        await writeFile(source, "candidate")
        await publish([{ source, destination }])
      }),
    ).rejects.toThrow("link or junction")
    expect(await readFile(path.join(real, "artifact"), "utf8")).toBe("user data")
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(path.join(root, ".cache", "build", key), { recursive: true, force: true })
  }
})

test("publication leaves an output directory intact if it gains files during the build", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "concorde-build-test-"))
  const key = buildKey("test", directory)
  const destination = path.join(directory, "web")
  const unrelated = path.join(destination, "verification.txt")
  try {
    await mkdir(destination)
    await expect(
      withBuild(key, [destination], async (stage, publish) => {
        const source = path.join(stage, "web")
        await mkdir(source)
        await writeFile(path.join(source, "index.html"), "new build")
        await writeFile(unrelated, "user data")
        await publish([{ source, destination, requireEmptyDestination: true }])
      }),
    ).rejects.toThrow("Refusing to replace build output")
    expect(await readFile(unrelated, "utf8")).toBe("user data")
    expect(await fileInfo(path.join(destination, "index.html"))).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
    await rm(path.join(root, ".cache", "build", key), { recursive: true, force: true })
  }
})
