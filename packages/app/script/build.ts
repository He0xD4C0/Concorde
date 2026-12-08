import path from "node:path"
import { buildKey, checkEmptyBuildOutput, cliOutput, runBuild, withBuild } from "../../../script/build-workspace"

const directory = path.resolve(import.meta.dir, "..")
const options: string[] = []
let output = "dist"
const args = process.argv.slice(2)
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === "--outDir") {
    output = args[++index] ?? ""
    if (!output) throw new Error("Missing Vite --outDir")
  } else if (arg.startsWith("--outDir=")) {
    output = arg.slice("--outDir=".length)
    if (!output) throw new Error("Missing Vite --outDir")
  } else {
    options.push(arg)
  }
}
const conventional = path.join(directory, "dist")
const destination = cliOutput(path.resolve(directory, output), conventional)
const requireEmptyDestination = destination !== conventional
await withBuild(buildKey("web", destination), [destination], async (stage, publish) => {
  if (requireEmptyDestination) await checkEmptyBuildOutput(destination)
  const source = path.join(stage, "dist")
  await runBuild(
    stage,
    "vite",
    [process.execPath, "x", "--no-install", "vite", "build", ...options, "--outDir", source, "--emptyOutDir"],
    { cwd: directory, env: { CONCORDE_WEB_OUT_DIR: source } },
  )
  await publish([{ source, destination, requireEmptyDestination }])
})
