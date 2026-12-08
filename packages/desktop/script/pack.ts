#!/usr/bin/env bun
import { $ } from "bun"
import { readAsarJson } from "app-builder-lib/out/asar/asar"
import { copyFile, cp, readdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { buildKey, root, runBuild, stagingPath, withBuild, withBuildLock } from "../../../script/build-workspace"
import { CLI_SHA256_FILE, cliSha256, readBundledCliSha256 } from "../src/main/service/cli-stage"
import { getCurrentCli, resolveChannel } from "./utils"
import { verifyBundles } from "./verify-bundles"

const dir = path.resolve(import.meta.dir, "..")
const cli = getCurrentCli()
const platform = cli.os === "win32" ? "win" : cli.os === "darwin" ? "mac" : "linux"
const app = process.env.OPENCODE_DESKTOP_APP
const destination = process.env.CONCORDE_DESKTOP_PACK_OUT
  ? await stagingPath(process.env.CONCORDE_DESKTOP_PACK_OUT)
  : path.join(root, "dist/desktop")
const built = process.env.CONCORDE_DESKTOP_BUILD_OUT ?? path.join(dir, "out")
const coreOutput = process.env.CONCORDE_CORE_BUILD_OUT ?? path.resolve(dir, "../cli/dist")

await withBuild(buildKey(`desktop-pack-${cli.target}`, destination), [destination], async (stage, publish) => {
  const artifacts = app
    ? await pack(stage)
    : await withBuildLock(buildKey("desktop-build", built), () =>
        withBuildLock(buildKey("cli", coreOutput), () => pack(stage)),
      )
  await publish(artifacts.map((source) => ({ source, destination: path.join(destination, path.basename(source)) })))
})

async function pack(stage: string) {
  const output = path.join(stage, "builder")
  const args = [
    process.execPath,
    "x",
    "--no-install",
    "electron-builder",
    `--${platform}`,
    `--${cli.cpu}`,
    "--publish",
    "never",
    "--config",
    "electron-builder.config.ts",
    `-c.directories.output=${output}`,
  ]
  const env: NodeJS.ProcessEnv = {}
  let windowsVersion: string | undefined
  if (app) {
    if (platform !== "win") throw new Error("OPENCODE_DESKTOP_APP is only supported for the Windows installer")
    const sourceApp = path.resolve(app)
    const resources = path.join(sourceApp, "resources")
    const manifest = await readAsarJson(path.join(resources, "app.asar"), "package.json")
    windowsVersion = manifest.version
    const digest = await cliSha256(path.join(resources, "opencode-cli.exe"))
    const shipped = readBundledCliSha256(resources)
    if (shipped && shipped !== digest) throw new Error(`Core checksum does not match: ${resources}`)
    const packaged = shipped ? sourceApp : path.join(stage, "prepackaged")
    if (!shipped) {
      await cp(sourceApp, packaged, { recursive: true })
      await writeFile(path.join(packaged, "resources", CLI_SHA256_FILE), digest)
    }
    args.push("--prepackaged", packaged)
  } else {
    await verifyBundles(built)
    if (platform === "linux") {
      const revision = process.env.CONCORDE_PACKAGE_REVISION ?? "1"
      if (!/^[1-9]\d*$/.test(revision)) throw new Error(`Invalid Linux package revision: ${revision}`)
      args.push(`-c.buildNumber=${revision}`)
      env.CONCORDE_DESKTOP_METAINFO = path.join(stage, "metainfo")
      await runBuild(
        stage,
        "metainfo",
        [process.execPath, "./script/copy-metainfo.ts", resolveChannel(), env.CONCORDE_DESKTOP_METAINFO],
        { cwd: dir },
      )
    } else {
      const core = path.join(coreOutput, cli.package.replace("@opencode/", ""))
      const manifest = await Bun.file(path.join(core, "package.json")).json()
      if (typeof manifest.version !== "string" || !manifest.version) throw new Error(`Missing Core version in ${core}`)
      if (platform === "win") windowsVersion = manifest.version
      env.CONCORDE_CORE_VERSION_FILE = path.join(stage, "opencode-cli.version")
      await Bun.write(env.CONCORDE_CORE_VERSION_FILE, manifest.version)
    }
    if (platform === "mac") {
      env.CONCORDE_CORE_EXECUTABLE = path.join(stage, "opencode")
      await copyFile(path.join(coreOutput, cli.package.replace("@opencode/", ""), "bin/opencode"), env.CONCORDE_CORE_EXECUTABLE)
      await $`codesign --force --sign - ${env.CONCORDE_CORE_EXECUTABLE}`
      args.push("--dir", "-c.mac.identity=null")
    }
  }
  if (platform === "win") {
    if (typeof windowsVersion !== "string" || !windowsVersion) throw new Error("Missing Windows package version")
    const override = process.env.OPENCODE_VERSION
    if (override !== undefined && override !== windowsVersion)
      throw new Error(`OPENCODE_VERSION ${override} does not match the packaged version ${windowsVersion}`)
    env.OPENCODE_VERSION = windowsVersion
  }
  if (process.env.CONCORDE_ELECTRON_DIST) args.push(`-c.electronDist=${process.env.CONCORDE_ELECTRON_DIST}`)
  await runBuild(stage, "electron-builder", args, { cwd: dir, env })
  const files =
    platform === "mac"
      ? [await archiveMacApp(output)]
      : (await readdir(output)).filter((file) =>
          platform === "win"
            ? file === `Concorde-win-${cli.cpu}-${windowsVersion}.exe`
            : /\.(deb|rpm)$/.test(file),
        )
  if (platform === "linux" ? ![".deb", ".rpm"].every((ext) => files.some((file) => file.endsWith(ext))) : files.length !== 1)
    throw new Error(`Missing desktop artifacts for ${cli.target} in ${output}: ${files.join(", ")}`)
  for (const file of files) {
    const info = await stat(path.join(output, file))
    if (!info.isFile() || !info.size) throw new Error(`Invalid desktop artifact: ${file}`)
  }
  return files.map((file) => path.join(output, file))
}

async function archiveMacApp(output: string) {
  const parent = path.join(output, cli.cpu === "arm64" ? "mac-arm64" : "mac")
  const bundles = (await readdir(parent)).filter((file) => file.endsWith(".app"))
  if (bundles.length !== 1) throw new Error(`Expected one .app bundle in ${parent}, found ${bundles.join(", ")}`)
  const file = `Concorde-mac-${cli.cpu}.app.tar`
  await $`tar -cf ${file} -C ${parent} ${bundles[0]}`.cwd(output)
  return file
}
