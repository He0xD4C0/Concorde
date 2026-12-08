import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const manifest = await Bun.file(path.join(root, "package.json")).json()
const tempRoot = process.platform === "win32" && process.env.GITHUB_ACTIONS === "true" && process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "Temp")
  : tmpdir()
const failures: string[] = []
const manifests = new Set<string>()

for (const pattern of manifest.workspaces.packages) {
  for await (const file of new Bun.Glob(`${pattern}/package.json`).scan(root)) manifests.add(file)
}

for (const file of [...manifests].sort()) {
  const pkg = await Bun.file(path.join(root, file)).json()
  if (!pkg.scripts?.test) continue
  const temporary = await mkdtemp(path.join(tempRoot, "cc-"))
  console.log(`::group::${pkg.name}`)
  try {
    const test = Bun.spawn([process.execPath, "run", "test"], {
      cwd: path.join(root, path.dirname(file)),
      env: {
        ...process.env,
        TMP: temporary,
        TEMP: temporary,
        TMPDIR: temporary,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(temporary, "bun-transpiler-cache"),
      },
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    })
    const exit = await test.exited
    if (exit !== 0) failures.push(`${pkg.name}: ${test.signalCode ?? exit}`)
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error) => {
      failures.push(`${pkg.name}: could not clean ${temporary}: ${error.message}`)
    })
    console.log("::endgroup::")
  }
}

if (failures.length) {
  console.error(`Failed workspace tests:\n${failures.join("\n")}`)
  process.exitCode = 1
}
