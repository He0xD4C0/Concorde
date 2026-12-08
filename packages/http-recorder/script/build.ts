#!/usr/bin/env bun
import { $ } from "bun"
import { buildLibrary } from "../../../script/build-workspace"
import path from "node:path"
import { readdir, rm } from "node:fs/promises"

await buildLibrary(process.cwd(), async (output) => {
  await $`bun tsc --emitDeclarationOnly --outDir ${output}`

  const build = await Bun.build({
    entrypoints: ["src/index.ts"],
    outdir: output,
    target: "node",
    format: "esm",
    packages: "external",
  })
  if (!build.success) throw new AggregateError(build.logs, "Failed to build @opencode/http-recorder")

  await Promise.all(
    (await readdir(output, { recursive: true }))
      .filter((file) => file.endsWith(".d.ts") && file !== "index.d.ts" && file !== "api.d.ts")
      .map((file) => rm(path.join(output, file))),
  )

  for (const file of ["index.d.ts", "api.d.ts"]) {
    if ((await Bun.file(path.join(output, file)).text()).includes(["import", "("].join("")))
      throw new Error(`${file} contains dynamic import syntax`)
  }
})
