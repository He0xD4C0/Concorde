import { $ } from "bun"
import { buildLibrary } from "./build-workspace"

await buildLibrary(process.cwd(), async (output) => {
  await $`bun tsc -p tsconfig.build.json --outDir ${output}`
})
