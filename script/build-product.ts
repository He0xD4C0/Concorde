import path from "node:path"
import { copyFile } from "node:fs/promises"
import { buildKey, root, runBuild, withBuild, withBuildLock } from "./build-workspace"
import { productVersion } from "./product-version"

const [platform, ...options] = process.argv.slice(2)
const skipWebUi = platform === "windows" && options.length === 1 && options[0] === "--skip-web-ui"
if ((platform !== "windows" && platform !== "linux") || (options.length > 0 && !skipWebUi)) {
  throw new Error("Usage: bun run build:product windows [--skip-web-ui] | linux")
}
const target = process.env.OPENCODE_TARGET ?? `${platform}-x64`
if (target !== `${platform}-x64` && target !== `${platform}-arm64`)
  throw new Error(`Unsupported product target: ${target}`)
const arch = target.endsWith("-arm64") ? "arm64" : "x64"
const version = await productVersion()
const channel = process.env.OPENCODE_CHANNEL ?? "latest"
const bun = process.execPath
const output = path.resolve(root, process.env.CONCORDE_PRODUCT_OUTPUT || "dist")
const coreName = `Concorde-core-${target}-${version}.${platform === "windows" ? "zip" : "tar.gz"}`
const coreDirectory = path.join(output, "core")
const coreDestination = path.join(coreDirectory, coreName)

if (platform === "linux") {
  await withBuild(`product-${target}`, [coreDirectory], async (stage, publish) => {
    const exported = path.join(stage, "export")
    await runBuild(stage, "docker", [
      "docker",
      "buildx",
      "build",
      "--platform",
      `linux/${arch === "x64" ? "amd64" : "arm64"}`,
      "--build-arg",
      `OPENCODE_VERSION=${version}`,
      "--build-arg",
      `OPENCODE_CHANNEL=${channel}`,
      "--target",
      "core-archive",
      "--output",
      `type=local,dest=${exported}`,
      ".",
    ])
    await publish([{ source: path.join(exported, coreName), destination: coreDestination }])
  })
  console.log(coreDestination)
} else {
  if (process.platform !== "win32") throw new Error("The Windows product build requires Windows")
  const desktopName = `Concorde-win-${arch}-${version}.exe`
  const desktopDirectory = path.join(output, "desktop")
  const desktopDestination = path.join(desktopDirectory, desktopName)
  await withBuild(`product-${target}`, [coreDirectory, desktopDirectory], async (publication, publish) => {
    const build = async (stage: string) => {
      const core = path.join(stage, "core")
      const desktop = path.join(stage, "desktop")
      const installer = path.join(stage, "installer")
      const env = {
        OPENCODE_TARGET: target,
        OPENCODE_CHANNEL: channel,
        OPENCODE_VERSION: version,
        OPENCODE_DESKTOP_APP: "",
        CONCORDE_CORE_BUILD_OUT: core,
        CONCORDE_DESKTOP_BUILD_OUT: desktop,
        CONCORDE_DESKTOP_PACK_OUT: installer,
      }
      await withBuildLock("dependencies", () =>
        runBuild(stage, "dependencies", [
          bun,
          "install",
          "--frozen-lockfile",
          "--no-progress",
          `--cpu=${arch === process.arch ? arch : "*"}`,
        ]),
      )
      await runBuild(
        stage,
        "core",
        [bun, "run", "--cwd", "packages/cli", "script/build.ts", "--skip-install", ...options, `--outdir=${core}`],
        { env },
      )
      const zip = path.join(stage, coreName)
      await runBuild(stage, "core-zip", [
        process.env.PYTHON ?? "python",
        "script/package-core.py",
        "--arch",
        arch,
        "--input",
        core,
        "--output",
        zip,
      ])
      await runBuild(stage, "desktop", [bun, "run", "--cwd", "packages/desktop", "build"], { env })
      await runBuild(stage, "installer", [bun, "run", "--cwd", "packages/desktop", "pack"], { env })
      const executable = path.join(installer, desktopName)
      const outputs = stage === publication
        ? { zip, executable }
        : { zip: path.join(publication, coreName), executable: path.join(publication, desktopName) }
      if (stage !== publication) {
        await copyFile(zip, outputs.zip)
        await copyFile(executable, outputs.executable)
      }
      await withBuildLock(buildKey(`desktop-pack-${target}`, desktopDirectory), () =>
        publish([
          { source: outputs.zip, destination: coreDestination },
          { source: outputs.executable, destination: desktopDestination },
        ]),
      )
    }
    if (path.relative(root, publication).startsWith("..") || path.isAbsolute(path.relative(root, publication)))
      await withBuild(`product-compile-${target}`, [], build)
    else await build(publication)
  })
  console.log(coreDestination)
  console.log(desktopDestination)
}
