#!/usr/bin/env node

import { execFileSync } from "node:child_process"
import { copyFile, cp, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const dist = path.resolve(root, process.argv[2] ?? "dist")
const manifest = JSON.parse(await readFile(path.join(root, "npm/package.json"), "utf8"))
const targets = [
  { target: "aarch64-apple-darwin", platform: "darwin", arch: "arm64" },
  { target: "x86_64-apple-darwin", platform: "darwin", arch: "x64" },
  { target: "aarch64-unknown-linux-gnu", platform: "linux", arch: "arm64", libc: "glibc", suffix: "gnu" },
  { target: "aarch64-unknown-linux-musl", platform: "linux", arch: "arm64", libc: "musl", suffix: "musl" },
  { target: "x86_64-unknown-linux-gnu", platform: "linux", arch: "x64", libc: "glibc", suffix: "gnu" },
  { target: "x86_64-unknown-linux-musl", platform: "linux", arch: "x64", libc: "musl", suffix: "musl" },
  { target: "aarch64-pc-windows-msvc", platform: "win32", arch: "arm64" },
  { target: "x86_64-pc-windows-msvc", platform: "win32", arch: "x64" },
]

// Keep the existing Node entry point. Bun supplies the same build lock and recovery as the other pack commands.
if (!process.versions.bun) {
  execFileSync("bun", [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" })
} else {
  const { buildKey, removeBuildPath, withBuild } = await import("../../../script/build-workspace.ts")
  const destination = path.join(dist, "npm")
  await withBuild(buildKey("pty-npm", destination), [destination], async (stage, publish) => {
    const output = path.join(stage, "npm")
    const temporary = path.join(stage, "extracted")
    for (const target of targets) {
      await prepare(target, output, temporary)
      await removeBuildPath(stage, temporary)
    }
    const dispatcher = path.join(output, "opencode-pty")
    await cp(path.join(root, "npm"), dispatcher, { recursive: true })
    await copyFile(path.join(root, "LICENSE"), path.join(dispatcher, "LICENSE"))
    await publish([{ source: output, destination }])
    console.log(manifest.name)
  })
}

async function prepare(target, output, temporary) {
  const suffix = [target.platform, target.arch, target.suffix].filter(Boolean).join("-")
  const name = `@opencode/pty-${suffix}`
  const directory = path.join(output, `opencode-pty-${suffix}`)
  const archive = path.join(dist, `opencode-pty-${manifest.version}-${target.target}.tar.gz`)
  const binary = target.platform === "win32" ? "opencode-pty.exe" : "opencode-pty"
  await mkdir(temporary)
  execFileSync("tar", ["-xzf", archive, "-C", temporary])
  const executable = path.join(temporary, `opencode-pty-${manifest.version}-${target.target}`, binary)
  const info = await stat(executable)
  if (!info.isFile() || !info.size) throw new Error(`Missing process-daemon executable: ${executable}`)
  await mkdir(path.join(directory, "bin"), { recursive: true })
  await copyFile(executable, path.join(directory, "bin", binary))
  await copyFile(path.join(root, "LICENSE"), path.join(directory, "LICENSE"))
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify(
      {
        name,
        version: manifest.version,
        description: `OpenCode persistent PTY service for ${suffix}`,
        license: "MIT",
        repository: { ...manifest.repository, directory: "packages/process-daemon" },
        os: [target.platform],
        cpu: [target.arch],
        ...(target.libc ? { libc: [target.libc] } : {}),
        exports: { "./package.json": "./package.json", [`./bin/${binary}`]: `./bin/${binary}` },
        files: ["bin"],
        publishConfig: { access: "public" },
      },
      null,
      2,
    ) + "\n",
  )
  console.log(name)
}
