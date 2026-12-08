import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Flock } from "../packages/util/src/flock.js"
import { Hash } from "../packages/util/src/hash.js"

export const root = await realpath(path.join(import.meta.dir, ".."))
const cache = path.join(root, ".cache", "build")
const locks = path.join(cache, "locks")

export async function fileInfo(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
}

function inside(parent: string, file: string) {
  const relative = path.relative(parent, file)
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function checkPath(file: string) {
  for (let parent = file; ; parent = path.dirname(parent)) {
    if ((await fileInfo(parent))?.isSymbolicLink()) throw new Error(`Build path is a link or junction: ${parent}`)
    if (parent === path.dirname(parent)) return
  }
}

export async function removeBuildPath(parent: string, file: string) {
  if (!inside(parent, file)) throw new Error(`Build cleanup escaped ${parent}: ${file}`)
  await checkPath(file)
  await rm(file, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

export function buildKey(label: string, destination: string) {
  const absolute = path.resolve(destination)
  const normalized = process.platform === "win32" ? absolute.toLowerCase() : absolute
  return `${label}-${createHash("sha256").update(normalized).digest("hex").slice(0, 12)}`
}

export function cliOutput(file: string, conventional: string) {
  if (
    file === conventional ||
    inside(conventional, file) ||
    inside(cache, file) ||
    (!inside(root, file) && file !== root && !inside(file, root) && path.dirname(file) !== file)
  )
    return file
  throw new Error(`CLI output must be a build directory outside the source tree: ${file}`)
}

export async function checkEmptyBuildOutput(file: string, destination = file) {
  const info = await fileInfo(file)
  if (info && (!info.isDirectory() || (await readdir(file)).length > 0)) {
    throw new Error(`Refusing to replace build output at ${destination}. Choose a new or empty output directory.`)
  }
}

export async function stagingPath(file: string) {
  const absolute = path.resolve(file)
  if (!inside(cache, absolute)) throw new Error(`Expected a path under ${cache}: ${file}`)
  await checkPath(absolute)
  return absolute
}

export async function buildLibrary(directory: string, build: (output: string) => Promise<void>) {
  const staging = process.env.CONCORDE_LIBRARY_DIR
  if (staging) return build(await stagingPath(staging))
  const destination = path.join(directory, "dist")
  await withBuild(buildKey("library", destination), [destination], async (stage, publish) => {
    const source = path.join(stage, "dist")
    await build(source)
    await publish([{ source, destination }])
  })
}

export async function withBuildLock<T>(key: string, run: () => Promise<T>) {
  const file = path.join(locks, Hash.fast(key) + ".lock")
  await checkPath(file)
  await checkPath(file + ".breaker")
  return Flock.withLock(key, run, { dir: locks, timeoutMs: 30 * 60_000 })
}

type Publication = { source: string; destination: string; requireEmptyDestination?: boolean }
type Pending = Publication & { hadDestination: boolean }
const journal = (stage: string) => path.join(stage, ".publish.json")
const backup = (stage: string, index: number) => path.join(stage, ".previous", String(index))

async function stagingBase(destination: string | undefined) {
  if (!destination || inside(root, destination)) return cache
  const parent = path.dirname(destination)
  await checkPath(parent)
  await mkdir(parent, { recursive: true })
  if ((await lstat(parent)).dev === (await lstat(root)).dev) return cache
  // External files can be on a different volume. Backups and replacement must share that volume.
  return path.join(parent, ".concorde-build")
}

async function checkPublication(stage: string, outputs: readonly string[], entry: Publication) {
  if (
    !inside(stage, entry.source) ||
    !outputs.some((out) => entry.destination === out || inside(out, entry.destination))
  )
    throw new Error(`Build publication escaped its output paths: ${entry.destination}`)
  await checkPath(entry.source)
  await checkPath(entry.destination)
}

async function rollback(stage: string, outputs: readonly string[]) {
  const file = journal(stage)
  await checkPath(file)
  if (!(await fileInfo(file))) return
  const entries: Pending[] = JSON.parse(await readFile(file, "utf8"))
  for (const [index, entry] of entries.entries()) {
    await checkPublication(stage, outputs, entry)
    const previous = backup(stage, index)
    await checkPath(previous)
    if (await fileInfo(previous)) {
      if (await fileInfo(entry.destination)) await rename(entry.destination, entry.source)
      await rename(previous, entry.destination)
    } else if (!entry.hadDestination && !(await fileInfo(entry.source)) && (await fileInfo(entry.destination))) {
      await rename(entry.destination, entry.source)
    }
  }
  await rm(file)
}

export async function withBuild<T>(
  key: string,
  outputs: readonly string[],
  run: (stage: string, publish: (files: Publication[]) => Promise<void>) => Promise<T>,
) {
  if (!/^[a-z0-9-]+$/.test(key)) throw new Error(`Invalid build key: ${key}`)
  return withBuildLock(key, async () => {
    for (const output of outputs) await checkPath(output)
    const base = await stagingBase(outputs[0])
    const job = path.join(base, key)
    const stage = path.join(job, "active")
    const failed = path.join(job, "failed")
    await rollback(stage, outputs)
    await removeBuildPath(job, stage)
    await mkdir(stage, { recursive: true })
    let result: T
    try {
      result = await run(stage, async (files) => {
        const entries: Pending[] = []
        for (const entry of files) {
          await checkPublication(stage, outputs, entry)
          const info = await fileInfo(entry.source)
          if (!info || (info.isFile() && info.size === 0)) throw new Error(`Missing build output: ${entry.source}`)
          if (entry.requireEmptyDestination) await checkEmptyBuildOutput(entry.destination)
          await mkdir(path.dirname(entry.destination), { recursive: true })
          entries.push({ ...entry, hadDestination: Boolean(await fileInfo(entry.destination)) })
        }
        if (entries.some((entry) => entry.hadDestination)) await mkdir(path.join(stage, ".previous"))
        const pending = journal(stage) + ".tmp"
        await writeFile(pending, JSON.stringify(entries), { flag: "wx" })
        await rename(pending, journal(stage))
        for (const [index, entry] of entries.entries()) {
          if (entry.hadDestination) {
            const previous = backup(stage, index)
            await rename(entry.destination, previous)
            // Check the moved directory in case files arrived after the earlier check.
            if (entry.requireEmptyDestination) await checkEmptyBuildOutput(previous, entry.destination)
          }
          await rename(entry.source, entry.destination)
        }
        await rm(journal(stage))
      })
    } catch (error) {
      try {
        await rollback(stage, outputs)
        await removeBuildPath(job, failed)
        await rename(stage, failed)
      } catch (recovery) {
        throw new AggregateError([error, recovery], `Could not recover build at ${stage}`)
      }
      console.error(`Build failed. Files and logs: ${failed}`)
      throw error
    }
    await removeBuildPath(job, stage)
    await removeBuildPath(base, job)
    if (base !== cache)
      await rmdir(base).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error
      })
    return result
  })
}

export async function runBuild(
  stage: string,
  name: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const file = path.join(stage, `${name}.log`)
  const proc = Bun.spawn(args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...options.env },
    stdin: "inherit",
    stdout: "pipe",
    stderr: "pipe",
  })
  const log = Bun.file(file).writer()
  try {
    await Promise.all([
      (async () => {
        for await (const chunk of proc.stdout) {
          process.stdout.write(chunk)
          await log.write(chunk)
        }
      })(),
      (async () => {
        for await (const chunk of proc.stderr) {
          process.stderr.write(chunk)
          await log.write(chunk)
        }
      })(),
    ])
  } finally {
    await log.end()
  }
  if ((await proc.exited) !== 0) throw new Error(`${name} failed (see ${path.basename(file)})`)
}
