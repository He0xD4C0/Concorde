#!/usr/bin/env bun

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { build } from "vite"
import { Script } from "@opencode/script"
import { embed } from "@opencode/script/highlights"
import pkg from "../package.json"
import { collectNodeAssets, copyNodeAssets, hashNodeAssets, seaAssetMap } from "./node-assets"
import { appArchiveAsset, mainConfig } from "../vite.node.config"
import { nodeExecArgv, nodeTarget, type NodeTarget } from "../src/node/target"
import { buildAppArchive } from "./app-assets"
import { copySandboxAssets } from "./sandbox-assets"
import { verifyArtifact } from "./verify-artifact"
import {
  buildKey,
  cliOutput,
  fileInfo,
  removeBuildPath,
  root,
  withBuild,
  withBuildLock,
} from "../../../script/build-workspace"
import { NativeArch } from "../../../script/native-arch"
import { bundledModelsSnapshot } from "../../core/script/models-snapshot"

const NODE_VERSION = "26.4.0"
const dir = path.resolve(import.meta.dirname, "..")
const output = cliOutput(
  path.resolve(dir, process.argv.find((arg) => arg.startsWith("--outdir="))?.slice("--outdir=".length) ?? "dist/node"),
  path.join(dir, "dist"),
)
const bundleOnly = process.argv.includes("--bundle-only")
const single = process.argv.includes("--single")
const skipInstall = process.argv.includes("--skip-install")
const appArchiveOnly = process.argv.includes("--app-archive-only")
const highlights = Script.preview ? undefined : embed(process.env.OPENCODE_RELEASE_NOTES)
const requestedArchive = process.env.OPENCODE_APP_ARCHIVE
const archivePath = requestedArchive ? path.resolve(dir, requestedArchive) : undefined
const requested = process.env.OPENCODE_TARGET
const allTargets = [
  nodeTarget("linux", "arm64"),
  nodeTarget("linux", "x64"),
  nodeTarget("darwin", "arm64"),
  nodeTarget("win32", "arm64"),
  nodeTarget("win32", "x64"),
]
const targets = requested
  ? allTargets.filter((target) => targetName(target) === requested)
  : single || bundleOnly
    ? [nodeTarget(process.platform, process.arch)]
    : allTargets

process.chdir(dir)
if (!skipInstall) {
  await withBuildLock("dependencies", async () => {
    run(process.execPath, ["install", "--frozen-lockfile", "--os=*", "--cpu=*"], root)
  })
}
if (appArchiveOnly) {
  if (!archivePath) throw new Error("--app-archive-only requires OPENCODE_APP_ARCHIVE")
  await withBuild(buildKey("node-app", archivePath), [archivePath], async (stage, publish) => {
    const source = path.join(stage, "app-archive.bin")
    await writeFile(source, await buildAppArchive(Script.channel, Script.version, { outDir: path.join(stage, "web") }))
    await publish([{ source, destination: archivePath }])
  })
} else {
  if (
    targets.length === 0 ||
    (!bundleOnly && targets.some((target) => target.platform === "darwin" && target.arch === "x64"))
  ) {
    if (requested === "darwin-x64" || (process.platform === "darwin" && process.arch === "x64"))
      throw new Error("Node 26.4 SEA does not support macOS x64")
    throw new Error(`Unknown Node target: ${requested}`)
  }
  const bundle = path.join(dir, "dist-node")
  const destinations = bundleOnly ? [bundle] : targets.map((target) => path.join(output, packageName(target)))
  await withBuild(
    buildKey("cli-node", bundleOnly ? bundle : output),
    [bundleOnly ? bundle : output],
    async (stage, publish) => {
      for (const destination of bundleOnly ? [] : destinations) {
        if (!(await fileInfo(destination))) continue
        const manifest = await Bun.file(path.join(destination, "package.json")).json()
        if (manifest.name !== "@opencode/" + path.basename(destination))
          throw new Error(`The Node CLI target directory contains unrelated files: ${destination}`)
      }
      const modelsSnapshot = await bundledModelsSnapshot()
      const appArchive = archivePath
        ? await Bun.file(archivePath).bytes()
        : await buildAppArchive(Script.channel, Script.version, { outDir: path.join(stage, "web") })
      await removeBuildPath(stage, path.join(stage, "web"))
      const builder =
        !bundleOnly || targets.some((target) => target.platform === process.platform && target.arch === process.arch)
          ? await resolveHostNode()
          : undefined
      for (const target of targets) await buildTarget(target, stage, appArchive, modelsSnapshot, builder)
      await publish(
        destinations.map((destination) => ({
          source: path.join(stage, bundleOnly ? "bundle" : path.basename(destination)),
          destination,
        })),
      )
    },
  )
}

// Vite silently rewrites text imports of known asset types (.txt) to asset
// URL strings when the raw-text plugin doesn't intercept them first — the
// bundle still builds and `--help` still runs, so only content assertions
// catch it. Guards the models.dev snapshot and the prompt/tool description
// text that ships inside the bundle.
async function assertTextImportsInlined(bundlePath: string) {
  const bundle = await readFile(bundlePath, "utf8")
  const markers = [
    { marker: '"zhipuai"', source: "models-dev snapshot" },
    { marker: "/assets/snapshot", source: "models-dev snapshot inlined as asset URL", forbidden: true },
    { marker: '="/assets/', source: "text import inlined as asset URL", forbidden: true },
  ]
  for (const { marker, source, forbidden } of markers) {
    const present = bundle.includes(marker)
    if (forbidden ? present : !present)
      throw new Error(`${bundlePath}: ${source} — text imports are not inlined as content (marker ${marker})`)
  }
}

async function buildTarget(
  target: NodeTarget,
  stage: string,
  appArchive: Uint8Array,
  modelsSnapshot: string,
  builder: string | undefined,
) {
  console.log(`building cli-node-${targetName(target)}`)
  const assets = await collectNodeAssets(target)
  const work = path.join(stage, "bundle")
  const bundle = path.join(work, "opencode.mjs")
  const assetHash = await hashNodeAssets(assets)
  const input = {
    version: Script.version,
    channel: Script.channel,
    highlights,
    modelsSnapshot,
    assetHash,
    target,
  }
  await copyNodeAssets(assets, work)
  await writeFile(path.join(work, "assets", appArchiveAsset), appArchive)
  await build({ ...mainConfig(input, work), configFile: false })
  await assertTextImportsInlined(bundle)
  if (bundleOnly) await verifyArtifact(bundle)

  const host = target.platform === process.platform && target.arch === process.arch
  if (host) {
    if (!builder) throw new Error("Node SEA builder is unavailable")
    run(builder, [...nodeExecArgv, bundle, "--version"])
    run(builder, [...nodeExecArgv, bundle, "--help"])
  }
  if (bundleOnly) return

  const name = packageName(target)
  const binary = target.platform === "win32" ? "opencode2-node.exe" : "opencode2-node"
  const output = path.join(stage, name, "bin", binary)
  if (!builder) throw new Error("Node SEA builder is unavailable")
  await mkdir(path.dirname(output), { recursive: true })
  const config = {
    main: bundle,
    mainFormat: "module",
    executable: await resolveTargetNode(target, builder),
    output: path.relative(dir, output),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    execArgv: nodeExecArgv,
    execArgvExtension: "none",
    assets: await seaAssetMap(work),
  }
  const configFile = path.join(work, "sea.json")
  await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`)
  run(builder, ["--build-sea", configFile])
  if (target.platform !== "win32") await chmod(output, 0o755)
  await NativeArch.verify(output, target.arch)
  if (target.platform === "darwin" && process.platform === "darwin") run("codesign", ["--sign", "-", output])
  if (target.platform === "darwin" && process.platform !== "darwin") {
    console.warn(`${output} must be signed on macOS before it can run`)
  }
  await copySandboxAssets(target.platform, target.arch, path.dirname(output))
  await writeFile(
    path.join(stage, name, "package.json"),
    `${JSON.stringify(
      {
        name: `@opencode/${name}`,
        version: Script.version,
        license: pkg.license,
        os: [target.platform],
        cpu: [target.arch],
      },
      null,
      2,
    )}\n`,
  )
  await verifyArtifact(path.join(stage, name))
  if (host) await smoke(output, path.join(work, "smoke"))
  await removeBuildPath(stage, work)
}

async function resolveHostNode() {
  const candidates = [process.env.NODE_BIN, "node"].filter((item): item is string => Boolean(item))
  for (const candidate of candidates) {
    const result = spawnSync(
      candidate,
      ["-p", "JSON.stringify({version:process.versions.node,path:process.execPath})"],
      {
        encoding: "utf8",
      },
    )
    if (result.status !== 0) continue
    const info = JSON.parse(result.stdout) as { version: string; path: string }
    if (info.version === NODE_VERSION) return realpath(info.path)
  }
  return resolveTargetNode(nodeTarget(process.platform, process.arch))
}

async function resolveTargetNode(target: NodeTarget, host?: string) {
  if (host && target.platform === process.platform && target.arch === process.arch) return host
  const cache = path.join(root, ".cache", "toolchains", "node")
  const platform = target.platform === "win32" ? "win" : target.platform
  const archiveName = `node-v${NODE_VERSION}-${platform}-${target.arch}`
  return withBuildLock(buildKey("node-runtime", path.join(cache, archiveName)), () =>
    downloadNode(target, cache, archiveName),
  )
}

async function downloadNode(target: NodeTarget, cache: string, archiveName: string) {
  const targetDirectory = path.join(cache, archiveName)
  const executable = path.join(targetDirectory, target.platform === "win32" ? "node.exe" : "bin/node")
  const temporary = path.join(cache, archiveName + ".tmp")
  await removeBuildPath(cache, temporary)
  if (
    (await stat(executable).then(
      () => true,
      () => false,
    )) &&
    (await stat(path.join(targetDirectory, ".verified")).then(
      () => true,
      () => false,
    ))
  )
    return realpath(executable)
  await mkdir(cache, { recursive: true })
  const extension = target.platform === "win32" ? "zip" : "tar.gz"
  const filename = `${archiveName}.${extension}`
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`
  const [response, sums] = await Promise.all([fetch(`${base}/${filename}`), fetch(`${base}/SHASUMS256.txt`)])
  if (!response.ok) throw new Error(`Failed to download Node ${NODE_VERSION}: ${response.status}`)
  if (!sums.ok) throw new Error(`Failed to download Node ${NODE_VERSION} checksums: ${sums.status}`)
  const data = new Uint8Array(await response.arrayBuffer())
  const expected = (await sums.text())
    .split("\n")
    .find((line) => line.endsWith(`  ${filename}`))
    ?.split(/\s+/)[0]
  if (!expected) throw new Error(`Missing checksum for ${filename}`)
  if (createHash("sha256").update(data).digest("hex") !== expected) throw new Error(`Checksum mismatch for ${filename}`)
  await mkdir(temporary)
  try {
    const archive = path.join(temporary, filename)
    await writeFile(archive, data)
    if (target.platform !== "win32" || process.platform === "win32") run("tar", ["-xf", archive, "-C", temporary])
    else run("unzip", ["-q", archive, "-d", temporary])
    const extracted = path.join(temporary, archiveName)
    await writeFile(path.join(extracted, ".verified"), expected + "\n")
    await removeBuildPath(cache, targetDirectory)
    await rename(extracted, targetDirectory)
  } finally {
    await removeBuildPath(cache, temporary)
  }
  return realpath(executable)
}

async function smoke(executable: string, cwd: string) {
  await mkdir(cwd)
  const env = { ...process.env, TMP: cwd, TEMP: cwd, TMPDIR: cwd }
  run(executable, ["--version"], cwd, env)
  run(executable, ["--help"], cwd, env)
}

function packageName(target: NodeTarget) {
  return "cli-node-" + targetName(target)
}

function targetName(target: NodeTarget) {
  return `${target.platform === "win32" ? "windows" : target.platform}-${target.arch}`
}

function run(command: string, args: readonly string[], cwd = dir, env = process.env) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status ?? "unknown"}`)
}
