import { existsSync } from "node:fs"
import path from "node:path"

export function* missingPackageTargets(specifier: string, importer: string) {
  if (specifier.startsWith("#")) return
  const parts = specifier.split("/")
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
  const start = path.dirname(importer)
  for (let directory = start; ; directory = path.dirname(directory)) {
    yield path.join(directory, "node_modules", name)
    if (existsSync(path.join(directory, "package.json")) || path.dirname(directory) === directory) return
  }
}
