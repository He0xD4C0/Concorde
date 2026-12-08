#!/usr/bin/env bun
import path from "node:path"
import { mkdir } from "node:fs/promises"
import { Script } from "@opencode/script"
import { archiveDir, npmDir, workspaces } from "@opencode/script/pack"
import { runBuild, withBuild, withBuildLock } from "./build-workspace"

const names = [
  "schema",
  "codemode",
  "theme",
  "ai",
  "util",
  "protocol",
  "client",
  "plugin",
  "plugin-browser",
  "core",
  "simulation",
  "server",
  "sdk",
  "ui",
  "cli",
]

await withBuild("npm-pack", [npmDir, archiveDir], async (stage, publish) => {
  const { packages } = await workspaces()
  await withBuildLock("dependencies", () =>
    runBuild(stage, "dependencies", [process.execPath, "install", "--frozen-lockfile", "--no-progress"]),
  )
  const env = {
    CONCORDE_PACK_STAGE: stage,
    OPENCODE_VERSION: Script.version,
    OPENCODE_CHANNEL: Script.channel,
  }
  for (const name of names) {
    const workspace = packages.get(`@opencode/${name}`)
    if (!workspace) throw new Error(`Missing release workspace: ${name}`)
    await runBuild(stage, `pack-${name}`, [process.execPath, "run", "pack"], { cwd: workspace.directory, env })
  }
  const archives = path.join(stage, "archives")
  await mkdir(archives, { recursive: true })
  await publish([
    { source: path.join(stage, "npm"), destination: npmDir },
    { source: archives, destination: archiveDir },
  ])
})
