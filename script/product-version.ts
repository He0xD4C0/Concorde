const versionFields = ["OPENCODE_VERSION", "CONCORDE_DESKTOP_VERSION", "CONCORDE_CORE_VERSION"] as const
const number = "(?:0|[1-9][0-9]*)"
const prerelease = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`
const semver = new RegExp(
  `^${number}\\.${number}\\.${number}(?:-${prerelease}(?:\\.${prerelease})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
)

export async function productVersion(env = process.env) {
  const overrides = versionFields.filter((field) => env[field] !== undefined)
  const version = overrides.length
    ? env[overrides[0]]!
    : (await Bun.file(new URL("../packaging/VERSION", import.meta.url)).text()).trim()
  if (overrides.some((field) => env[field] !== version))
    throw new Error(`Conflicting release versions: ${overrides.join(", ")} must agree`)
  if (version.trim() !== version || !semver.test(version))
    throw new Error(`Invalid product version: ${JSON.stringify(version)}`)
  return version
}

if (import.meta.main) console.log(await productVersion())
