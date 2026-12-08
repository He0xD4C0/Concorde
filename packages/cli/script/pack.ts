#!/usr/bin/env bun
import { $ } from "bun"
import pkg from "../package.json"
import { Script } from "@opencode/script"
import { archiveDir, npmDir, packTarball } from "@opencode/script/pack"
import { chmod, copyFile, cp, mkdir, readdir, stat, utimes } from "node:fs/promises"
import path from "node:path"
import {
  buildKey,
  fileInfo,
  removeBuildPath,
  stagingPath,
  withBuild,
  withBuildLock,
} from "../../../script/build-workspace"

// Packs the built CLI (dist/) into npm tarballs in dist/npm and standalone archives in dist/archives at
// the repository root. The release workflow signs the macOS and Windows packages and archives afterwards.
const dir = path.resolve(import.meta.dir, "..")
const root = path.join(dir, "dist")
const aggregate = process.env.CONCORDE_PACK_STAGE
process.chdir(dir)

if (aggregate) await packAll(await stagingPath(aggregate))
else
  await withBuild("npm-pack", [npmDir, archiveDir], async (stage, publish) => {
    await packAll(stage)
    const outputs = []
    for (const [name, destination] of [
      ["npm", npmDir],
      ["archives", archiveDir],
    ] as const) {
      const folder = path.join(stage, name)
      if (!(await fileInfo(folder))) continue
      for (const file of await readdir(folder))
        outputs.push({ source: path.join(folder, file), destination: path.join(destination, file) })
    }
    await publish(outputs)
  })

async function packAll(stage: string) {
  await withBuildLock(buildKey("cli", root), () =>
    withBuildLock(buildKey("cli-node", path.join(root, "node")), async () => {
      await packDistribution(stage, {
        root,
        name: pkg.name,
        command: "opencode",
        legacyCommand: "opencode2",
        binary: "opencode",
        packagePrefix: "@opencode/cli-",
        archive: (target) => target.startsWith("linux-"),
      })
      if (await fileInfo(path.join(root, "node"))) {
        await packDistribution(stage, {
          root: path.join(root, "node"),
          name: "@opencode/cli-node",
          command: "opencode2-node",
          binary: "opencode2-node",
          packagePrefix: "@opencode/cli-node-",
          archive: () => true,
        })
      }
    }),
  )
}

async function packDistribution(
  stage: string,
  input: {
    root: string
    name: string
    command: string
    legacyCommand?: string
    binary: string
    packagePrefix: string
    archive: (target: string) => boolean
  },
) {
  const binaries: Record<string, string> = {}
  for (const filepath of Array.from(new Bun.Glob("*/package.json").scanSync({ cwd: input.root })).sort()) {
    const item = await Bun.file(`${input.root}/${filepath}`).json()
    if (!item.name.startsWith(input.packagePrefix)) continue
    binaries[item.name] = item.version
  }
  console.log(input.name, "binaries", binaries)
  const versions = new Set(Object.values(binaries))
  if (versions.size > 1) throw new Error(`Binary package versions do not match for ${input.name}`)
  const version = versions.values().next().value
  if (!version) throw new Error(`No binary packages found for ${input.name}`)
  if (version !== Script.version) throw new Error(`Expected ${Script.version}, got ${version} for ${input.name}`)

  const dispatcher = path.join(stage, "dispatchers", input.command)
  await mkdir(path.join(dispatcher, "bin"), { recursive: true })
  await copyFile(path.join(dir, "script/postinstall.mjs"), path.join(dispatcher, "postinstall.mjs"))
  await Bun.write(
    path.join(dispatcher, "bin", input.command + ".exe"),
    [
      `echo "Error: ${input.name}'s postinstall script was not run." >&2`,
      'echo "" >&2',
      'echo "This occurs when installation scripts are disabled." >&2',
      'echo "Run the package postinstall script or reinstall with scripts enabled." >&2',
      "exit 1",
      "",
    ].join("\n"),
  )
  const manifest = {
    name: input.name,
    bin: {
      [input.command]: `./bin/${input.command}.exe`,
      ...(input.legacyCommand ? { [input.legacyCommand]: `./bin/${input.command}.exe` } : {}),
    },
    ...(input.command !== input.binary ? { opencodeSourceBinary: input.binary } : {}),
    scripts: { postinstall: "node ./postinstall.mjs" },
    version,
    license: pkg.license,
    os: ["darwin", "linux", "win32"],
    cpu: ["arm64", "x64"],
    optionalDependencies: binaries,
  }
  await Bun.write(path.join(dispatcher, "package.json"), JSON.stringify(manifest, null, 2))
  const npm = path.join(stage, "npm")
  const archives = path.join(stage, "archives")
  for (const name of Object.keys(binaries)) {
    const target = name.slice(input.packagePrefix.length)
    const directory = path.join(input.root, name.replace("@opencode/", ""))
    const executable = input.binary + (target.startsWith("windows-") ? ".exe" : "")
    const source = path.join(directory, "bin", executable)
    const info = await stat(source)
    if (!info.isFile() || !info.size) throw new Error(`Missing CLI executable: ${source}`)
    const binaryManifest = await Bun.file(path.join(directory, "package.json")).json()
    let packageDir = directory
    if (process.platform !== "win32" && !(info.mode & 0o111)) {
      packageDir = path.join(stage, "binaries", path.basename(directory))
      await cp(directory, packageDir, { recursive: true })
      await chmod(path.join(packageDir, "bin", executable), 0o755)
    }
    await packTarball(packageDir, npm, binaryManifest)
    if (packageDir !== directory) await removeBuildPath(stage, packageDir)
    if (input.archive(target)) {
      await mkdir(archives, { recursive: true })
      await archive(stage, archives, source, target, input.binary)
    }
  }
  await packTarball(dispatcher, npm, manifest)
}

async function archive(stage: string, outputDir: string, source: string, target: string, binary: string) {
  const bin = path.dirname(source)
  const sandbox = path.join(bin, "sandbox")
  const includeSandbox = (await fileInfo(sandbox))?.isDirectory()
  const files = includeSandbox ? [path.basename(source), "sandbox"] : [path.basename(source)]
  if (target.startsWith("linux-")) {
    const output = path.join(outputDir, `${binary}-${target}.tar.gz`)
    const script = path.resolve(import.meta.dir, "../../../script/package-tar.py")
    await $`${process.env.PYTHON ?? "python"} ${script} ${output} ${bin} ${files}`
    return
  }
  const directory = path.join(stage, "archive-source", target)
  const file = path.join(directory, path.basename(source))
  const timestamp = new Date("1980-01-01T00:00:00Z")
  await mkdir(directory, { recursive: true })
  await copyFile(source, file)
  await chmod(file, 0o755)
  await utimes(file, timestamp, timestamp)
  if (includeSandbox) {
    const destination = path.join(directory, "sandbox")
    await cp(sandbox, destination, { recursive: true })
    for (const name of await readdir(destination)) await utimes(path.join(destination, name), timestamp, timestamp)
    await utimes(destination, timestamp, timestamp)
  }
  const output = path.join(outputDir, `${binary}-${target}.zip`)
  if (process.platform === "win32") {
    await $`tar -acf ${output} ${files}`.cwd(directory)
  } else {
    await $`zip -X -q -r ${output} ${files}`.cwd(directory)
  }
  await removeBuildPath(stage, directory)
}
