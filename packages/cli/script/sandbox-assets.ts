import { chmod, copyFile, mkdir } from "node:fs/promises"
import path from "node:path"

const sdk = path.resolve(import.meta.dirname, "../../core/node_modules/@microsoft/mxc-sdk/bin")

export async function copySandboxAssets(platform: string, arch: "x64" | "arm64", bin: string) {
  if (platform !== "win32" && platform !== "linux") return
  const files = platform === "win32" ? ["wxc-exec.exe", "mxc_ffi.dll"] : ["lxc-exec", "libmxc_ffi.so"]
  const sandbox = path.join(bin, "sandbox")
  await mkdir(sandbox, { recursive: true })
  for (const file of files) await copyFile(path.join(sdk, arch, file), path.join(sandbox, file))
  await copyFile(path.join(sdk, "..", "LICENSE.md"), path.join(sandbox, "LICENSE.md"))
  if (platform === "linux") await chmod(path.join(sandbox, "lxc-exec"), 0o755)
}
