export * as DesktopCli from "./desktop-cli"

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { promisify } from "node:util"
import { app } from "electron"
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { chmod, copyFile, mkdir, rename } from "node:fs/promises"
import { dirname } from "node:path"
import { DesktopPaths } from "../paths"
import { BUNDLED_CLI_VERSION_KEY } from "../storage/keys"
import { getStore } from "../storage/store"
import { cliSha256, readBundledCliSha256, stageCli } from "./cli-stage"
import { parseCliVersion, stageName } from "./cli-version"
import { DesktopCliState } from "./desktop-cli-state"

const execFileAsync = promisify(execFile)

// The first `--version` after an update can take several seconds while antivirus scans the executable.
const RUN_TIMEOUT_MS = 30_000

export interface Resolved {
  readonly version: string
  readonly command: readonly string[]
  readonly binary?: string
  readonly binarySha256?: string
}

export interface Interface {
  readonly resolve: Effect.Effect<Resolved>
  readonly install: Effect.Effect<string, Error>
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/DesktopCli") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const path = yield* Path.Path

    // A failed lookup (for example a stage copy that antivirus held open) runs again on the next use.
    const resolve = yield* DesktopCliState.make(
      make().pipe(Effect.provide(yield* Effect.context<FileSystem.FileSystem | Path.Path>()), Effect.orDie),
    )

    const install = Effect.gen(function* () {
      if (process.platform !== "darwin") return yield* Effect.fail(new Error("CLI installation requires macOS"))
      const cli = yield* resolve

      if (!cli.binary) return yield* Effect.fail(new Error("Bundled CLI executable is unavailable"))
      const home = app.getPath("home")
      const destination = path.join(home, ".local", "bin", "concorde")
      const source = cli.binary
      yield* Effect.tryPromise({
        try: async () => {
          await mkdir(dirname(destination), { recursive: true })
          const temp = destination + "." + process.pid + ".tmp"
          await copyFile(source, temp)
          await chmod(temp, 0o755)
          await rename(temp, destination)
        },
        catch: error => error instanceof Error ? error : new Error(String(error)),
      })
      return destination
    })

    return Service.of({ resolve, install })
  }),
)

const make = Effect.fn("DesktopCli.resolve")(function* () {
  if (app.isPackaged && process.platform === "linux") {
    const binary = "/usr/bin/concorde"
    const version = yield* bundledVersion(binary)
    return { version, binary, command: [binary] } satisfies Resolved
  }
  const development = !app.isPackaged && process.env.OPENCODE_DESKTOP_CLI_DEV
  const version = process.env.OPENCODE_VERSION ?? "local"

  const cli = development
    ? {
        version,
        // Bun's transpiler cache key includes the define table, and the dev version changes on every
        // run. Reading it from the inherited environment keeps the define fixed and the cache warm.
        command: [
          "bun",
          "run",
          "--cwd",
          development,
          "--define=OPENCODE_VERSION=process.env.OPENCODE_VERSION",
          "src/index.ts",
        ],
        binary: undefined,
      }
    : yield* resolveBundledCli(!app.isPackaged && process.env.OPENCODE_DESKTOP_ISOLATED_SERVER === "1")

  return cli satisfies Resolved
})

const resolveBundledCli = Effect.fn("DesktopCli.resolveBundled")(function* (isolated: boolean) {
  const path = yield* Path.Path
  const paths = yield* DesktopPaths.resolve

  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, executableName())
    : process.env.CONCORDE_DESKTOP_PREVIEW_CORE ??
      path.join(paths.developmentResourcesRoot, isolated ? developmentExecutableName() : executableName())

  yield* Effect.logInfo("v2 CLI executable resolved", { bundled, packaged: app.isPackaged })
  const version = yield* bundledVersion(bundled)
  if (!app.isPackaged && !isolated) return { version, binary: bundled, command: [bundled] }

  const binarySha256 = yield* Effect.tryPromise(async () =>
    (app.isPackaged ? readBundledCliSha256(path.dirname(bundled)) : undefined) ?? await cliSha256(bundled),
  )
  const binary = yield* installCli(bundled, version, binarySha256)
  return { version, binary, binarySha256, command: [binary] }
})

// Spawning the bundled executable for `--version` costs ~400 ms of startup on a 200 MB binary (and
// several seconds on the first launch after an update, while the antivirus scans it). The build
// writes the version next to the executable, so a packaged app never spawns; the per-identity cache
// covers executables that arrived without that file.
const bundledVersion = Effect.fn("DesktopCli.bundledVersion")(function* (bundled: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  // Synchronous on purpose: this sits on the path to the first window's IPC port, and a queued
  // async read waits behind everything else the main thread is doing at that moment.
  const shipped = yield* Effect.sync(() => {
    try {
      return readFileSync(path.join(path.dirname(bundled), "opencode-cli.version"), "utf8").trim()
    } catch {
      return ""
    }
  })

  if (shipped) {
    yield* Effect.logInfo("v2 CLI version bundled", { version: shipped })

    return shipped
  }

  const stat = yield* fs.stat(bundled).pipe(Effect.orElseSucceed(() => undefined))
  const identity = stat ? `${stat.size}:${Option.getOrUndefined(stat.mtime)?.getTime() ?? ""}` : undefined
  const store = getStore()
  const cached = Option.getOrUndefined(Schema.decodeUnknownOption(VersionCache)(store.get(BUNDLED_CLI_VERSION_KEY)))

  if (identity && cached?.path === bundled && cached.identity === identity) {
    yield* Effect.logInfo("v2 CLI version reused", { version: cached.version })

    return cached.version
  }

  const version = parseCliVersion(yield* run(bundled, ["--version"]))

  if (identity)
    store.set(BUNDLED_CLI_VERSION_KEY, { path: bundled, identity, version } satisfies typeof VersionCache.Type)

  return version
})

const VersionCache = Schema.Struct({ path: Schema.String, identity: Schema.String, version: Schema.String })

const ExecFailure = Schema.Struct({ stdout: Schema.optional(Schema.String), stderr: Schema.optional(Schema.String) })

const installCli = Effect.fn("DesktopCli.install")(function* (source: string, version: string, digest: string) {
  const path = yield* Path.Path
  // A same-version replacement may still be running from its old stage on Windows.
  const directory = path.join(app.getPath("userData"), "cli", stageName(version, process.arch, digest))
  const destination = path.join(directory, executableName())
  const reused = yield* Effect.tryPromise(() => stageCli(source, destination, digest))
  yield* Effect.logInfo(reused ? "v2 CLI staged executable reused" : "v2 CLI executable staged", {
    source, path: destination, version, digest,
  })

  return destination
})

const run = Effect.fn("DesktopCli.run")(function* (binary: string, args: string[]) {
  yield* Effect.logInfo("v2 CLI command started", { binary, args })

  const result = yield* Effect.tryPromise(() =>
    execFileAsync(binary, args, { windowsHide: true, timeout: RUN_TIMEOUT_MS }),
  ).pipe(
    Effect.tapError((error) => {
      const output = Option.getOrUndefined(Schema.decodeUnknownOption(ExecFailure)(error.cause))

      return Effect.logError("v2 CLI command failed", {
        args,
        error: error.cause instanceof Error ? error.cause.message : String(error.cause),
        stdout: output?.stdout?.trim() ?? "",
        stderr: output?.stderr?.trim() ?? "",
      })
    }),
  )

  const stdout = result.stdout.trim()
  const stderr = result.stderr.trim()
  yield* Effect.logInfo("v2 CLI command completed", { args, stdout, stderr })

  return stdout
})

function executableName() {
  return process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"
}

function developmentExecutableName() {
  return process.platform === "win32" ? "opencode-cli-dev.exe" : "opencode-cli-dev"
}
