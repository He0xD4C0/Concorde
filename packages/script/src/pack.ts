import { $ } from "bun"
import { cp, mkdir, readdir } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { fileInfo, removeBuildPath, root, runBuild, stagingPath, withBuild } from "../../../script/build-workspace.js"

export const npmDir = path.join(root, "dist", "npm")
export const archiveDir = path.join(root, "dist", "archives")

const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
type Manifest = {
  name: string
  version: string
  files?: string[]
  exports?: Record<string, string | null | Record<string, string>>
  imports?: Record<string, Record<string, string>>
  bin?: Record<string, string>
} & Partial<Record<(typeof sections)[number], Record<string, string>>>

type Options = {
  types?: string
  source?: boolean
  workspaceOnly?: readonly string[]
  verify?: (tarball: string) => Promise<void>
}

export async function workspaces() {
  const { workspaces } = (await Bun.file(path.join(root, "package.json")).json()) as {
    workspaces: { packages: string[]; catalog: Record<string, string> }
  }
  const packages = new Map<string, { version: string; directory: string }>()
  for (const pattern of workspaces.packages) {
    for await (const file of new Bun.Glob(pattern + "/package.json").scan({ cwd: root, absolute: true })) {
      const { name, version } = (await Bun.file(file).json()) as Manifest
      packages.set(name, { version, directory: path.dirname(file) })
    }
  }
  return { packages, catalog: workspaces.catalog }
}

export function tarballName({ name, version }: Pick<Manifest, "name" | "version">) {
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`
}

export async function packTarball(directory: string, destination: string, manifest: Manifest) {
  await mkdir(destination, { recursive: true })
  const filename = tarballName(manifest)
  await $`bun pm pack --ignore-scripts --destination ${destination}`.cwd(directory).quiet()
  const packed = JSON.parse(await $`tar -xOzf ${filename} package/package.json`.cwd(destination).text()) as Manifest
  for (const key of ["name", "version", "exports", "imports", "bin", ...sections] as const) {
    if (!isDeepStrictEqual(manifest[key], packed[key])) {
      throw new Error(`Unexpected ${key} in ${filename}`)
    }
  }
  for (const [key, entry] of Object.entries(packed.exports ?? {})) {
    if (entry && typeof entry !== "string" && entry.types && Object.keys(entry)[0] !== "types")
      throw new Error(`Types must be the first export condition for ${key} in ${filename}`)
  }
  const paths = new Set((await $`tar -tzf ${filename}`.cwd(destination).text()).trim().split(/\r?\n/))
  const targets = [
    ...Object.values(packed.exports ?? {}).flatMap((value) =>
      value && typeof value === "object" ? Object.values(value) : [value],
    ),
    ...Object.values(packed.imports ?? {}).flatMap((value) => Object.values(value)),
    ...Object.values(packed.bin ?? {}),
  ]
  const missing = targets.filter(
    (value) => value?.startsWith("./") && !value.includes("*") && !paths.has("package/" + value.slice(2)),
  )
  if (missing.length) throw new Error(`Missing files in ${filename}: ${missing.join(", ")}`)
  if (paths.size <= 1) throw new Error(`Empty npm package: ${filename}`)
  return path.join(destination, filename)
}

export async function pack(directory: string, options: Options = {}) {
  const aggregate = process.env.CONCORDE_PACK_STAGE
  if (aggregate) return packLibrary(directory, options, await stagingPath(aggregate), process.env.OPENCODE_VERSION)
  return withBuild("npm-pack", [npmDir, archiveDir], async (stage, publish) => {
    const source = await packLibrary(directory, options, stage)
    const destination = path.join(npmDir, path.basename(source))
    await publish([{ source, destination }])
    return destination
  })
}

async function packLibrary(directory: string, options: Options, stage: string, releaseVersion?: string) {
  const pkg = (await Bun.file(path.join(directory, "package.json")).json()) as Manifest
  const version = releaseVersion ?? pkg.version
  const packageDir = path.join(stage, "packages", pkg.name.replace(/^@/, "").replace("/", "-"))
  await mkdir(packageDir, { recursive: true })
  const buildOutput = path.join(packageDir, "dist")
  await runBuild(stage, path.basename(packageDir), [process.execPath, "run", "build"], {
    cwd: directory,
    env: { CONCORDE_LIBRARY_DIR: buildOutput },
  })

  const types = options.types ?? "./dist/"
  const declaration = (value: string) => value.replace("./src/", types).replace(/\.tsx?$/, ".d.ts")
  const output = (value: string) => value.replace("./src/", "./dist/").replace(/\.tsx?$/, ".js")
  const exports = Object.fromEntries(
    Object.entries(pkg.exports ?? {}).map(([key, value]) => {
      if (value === null || options.workspaceOnly?.includes(key)) return [key, null]
      if (typeof value !== "string" || !/\.tsx?$/.test(value)) return [key, value]
      return [key, { types: declaration(value), import: options.source ? value : output(value) }]
    }),
  )
  const imports =
    pkg.imports &&
    Object.fromEntries(
      Object.entries(pkg.imports).map(([key, conditions]) => [
        key,
        Object.fromEntries(
          Object.entries(conditions).map(([condition, value]) => [
            condition,
            condition === "types" ? declaration(value) : output(value),
          ]),
        ),
      ]),
    )
  const { packages, catalog } = await workspaces()
  const manifest: Manifest = { ...pkg, version, exports, ...(imports ? { imports } : {}) }
  for (const section of sections) {
    if (!manifest[section]) continue
    manifest[section] = Object.fromEntries(
      Object.entries(manifest[section]).map(([name, specifier]) => {
        const resolved =
          specifier === "workspace:*"
            ? (releaseVersion ?? packages.get(name)?.version)
            : specifier === "catalog:"
              ? catalog[name]
              : specifier
        if (!resolved || /^(workspace|catalog):/.test(resolved))
          throw new Error(`Unresolved dependency ${name} in ${pkg.name}`)
        return [name, resolved]
      }),
    )
  }

  const files = new Set<string>()
  for (const pattern of pkg.files ?? []) {
    if (pattern.startsWith("!") || pattern === "dist" || pattern.startsWith("dist/")) continue
    for await (const file of new Bun.Glob(pattern).scan({ cwd: directory, onlyFiles: false, dot: true }))
      files.add(file)
  }
  for (const file of await readdir(directory)) {
    if (/^(readme|licen[cs]e|copying)(\.|$)/i.test(file) || file === ".npmignore") files.add(file)
  }
  for (const file of files) {
    const source = path.join(directory, file)
    const info = await fileInfo(source)
    if (info?.isSymbolicLink() || !info) continue
    const destination = path.join(packageDir, file)
    await mkdir(path.dirname(destination), { recursive: true })
    await cp(source, destination, { recursive: true })
  }
  await Bun.write(path.join(packageDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
  const tarball = await packTarball(packageDir, path.join(stage, "npm"), manifest)
  await options.verify?.(tarball)
  await removeBuildPath(stage, packageDir)
  return tarball
}
