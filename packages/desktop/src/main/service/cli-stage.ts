import { createHash } from "node:crypto"
import { createReadStream, readFileSync } from "node:fs"
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

export const CLI_SHA256_FILE = "opencode-cli.sha256"

export function cliSandboxFiles(platform: string) {
  if (platform === "win32") return ["wxc-exec.exe", "mxc_ffi.dll"]
  if (platform === "linux") return ["lxc-exec", "libmxc_ffi.so"]
  return []
}

export async function cliSha256(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

export function readBundledCliSha256(directory: string) {
  const file = join(directory, CLI_SHA256_FILE)
  try {
    const digest = readFileSync(file, "utf8").trim()
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid Core checksum: ${file}`)
    return digest
  } catch (error) {
    if (!missing(error)) throw error
  }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT"
}

export async function stageCli(source: string, destination: string, digest: string) {
  const directory = dirname(destination)
  const sandbox = join(directory, "sandbox")
  const cachedDigest = await cliSha256(destination).catch((error) => {
    if (!missing(error)) throw error
  })
  const sandboxFiles = cliSandboxFiles(process.platform)
  const cachedSandbox = await Promise.all(sandboxFiles.map((file) => stat(join(sandbox, file)).catch((error) => {
    if (!missing(error)) throw error
  })))
  const filesToStage = sandboxFiles.filter((_, index) => {
    const file = cachedSandbox[index]
    return !file?.isFile() || file.size === 0
  })
  const reused = cachedDigest === digest
  if (reused && filesToStage.length === 0) return true

  await mkdir(directory, { recursive: true })
  const temporary = await mkdtemp(join(directory, ".stage-"))
  try {
    const binary = join(temporary, basename(destination))
    if (!reused) {
      await copyFile(source, binary)
      if ((await cliSha256(binary)) !== digest) throw new Error(`Core checksum does not match: ${source}`)
      if (process.platform !== "win32") await chmod(binary, 0o755)
    }
    if (filesToStage.length > 0) {
      const stagedSandbox = join(temporary, "sandbox")
      await mkdir(stagedSandbox)
      for (const file of filesToStage) {
        const bundled = join(dirname(source), "sandbox", file)
        const staged = join(stagedSandbox, file)
        await copyFile(bundled, staged)
        if ((await stat(staged)).size === 0) throw new Error(`Bundled sandbox file must be non-empty: ${bundled}`)
      }
      await mkdir(sandbox, { recursive: true })
      for (const file of filesToStage) await rename(join(stagedSandbox, file), join(sandbox, file))
    }
    if (!reused) await rename(binary, destination)
    return reused
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
