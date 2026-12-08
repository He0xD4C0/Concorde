#!/usr/bin/env bun
import { $ } from "bun"
import path from "node:path"
import { buildKey, fileInfo, runBuild, stagingPath, withBuild } from "../../../script/build-workspace"
import { getCurrentCli } from "./utils"
import { verifyBundles } from "./verify-bundles"

const dir = path.resolve(import.meta.dir, "..")
if (process.argv[2] === "--preview") {
  const args = process.argv.slice(3)
  const env = { ...process.env }
  if (!args.includes("--help") && !args.includes("-h")) {
    const target = getCurrentCli()
    const binary = path.join(
      dir,
      "../cli/dist",
      target.package.replace("@opencode/", ""),
      "bin",
      target.os === "win32" ? "opencode.exe" : "opencode",
    )
    if (!(await fileInfo(binary))?.isFile()) throw new Error(`Build Core for ${target.target} before opening the preview`)
    await $`bun run install-electron`.cwd(dir)
    env.CONCORDE_DESKTOP_PREVIEW_CORE = binary
  }
  const preview = Bun.spawn(
    [process.execPath, "x", "--no-install", "electron-vite", "preview", ...args],
    {
      cwd: dir,
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  process.exitCode = await preview.exited
} else {
  const destination = process.env.CONCORDE_DESKTOP_BUILD_OUT
    ? await stagingPath(process.env.CONCORDE_DESKTOP_BUILD_OUT)
    : path.join(dir, "out")
  await withBuild(buildKey("desktop-build", destination), [destination], async (stage, publish) => {
    const source = path.join(stage, "out")
    await runBuild(
      stage,
      "electron-vite",
      [process.execPath, "x", "--no-install", "electron-vite", "build", "--outDir", source, "--logLevel", "warn"],
      { cwd: dir },
    )
    await verifyBundles(source)
    await publish([{ source, destination }])
  })
}
