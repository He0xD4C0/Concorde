#!/usr/bin/env bun

import { $ } from "bun"
import { buildLibrary } from "../../../script/build-workspace"
import path from "node:path"
import { fileURLToPath } from "node:url"

process.chdir(fileURLToPath(new URL("..", import.meta.url)))

await buildLibrary(process.cwd(), async (output) => {
  await $`bun tsc -p tsconfig.build.json --outDir ${output}`
  const files = await Array.fromAsync(new Bun.Glob("**/*.ts").scan({ cwd: "src" })).then((items) =>
    items.map((item) => `src/${item}`),
  )
  const transpiler = new Bun.Transpiler({ loader: "ts", target: "bun" })
  await Promise.all(
    files.map(async (file) =>
      Bun.write(
        path.join(output, file.slice("src/".length).replace(/\.ts$/, ".js")),
        await transpiler.transform(await Bun.file(file).text()),
      ),
    ),
  )
})
