#!/usr/bin/env bun

import { $ } from "bun"
import { fileURLToPath } from "node:url"
import { buildLibrary } from "../../../script/build-workspace.js"

process.chdir(fileURLToPath(new URL("..", import.meta.url)))

await buildLibrary(process.cwd(), async (output) => {
  await $`bun tsc -p tsconfig.build.json --outDir ${output}`
})
