export function parseCliVersion(output: string) {
  const marker = output.lastIndexOf(" v")
  const version = marker === -1 ? output : output.slice(marker + 2)

  if (!version) throw new Error("V2 CLI did not provide a version")

  return version
}

export function serviceVersion(input: {
  readonly channel: "local" | "dev" | "beta" | "prod"
  readonly isolated?: boolean
  readonly mode: "initial" | "reconnect"
  readonly version: string
}) {
  if (input.mode === "reconnect") return undefined

  if (input.channel === "beta" && !input.isolated) return undefined

  return input.version
}

// Retrying on timeout can also replace a server stuck in a migration longer than 120 s, which is accepted.
export function shouldRetryEnsure(version: string | undefined, message: string) {
  if (version !== undefined) return false

  return (
    message === "Background service failed to start" ||
    message === "Timed out waiting for the background service to start"
  )
}

export function stageName(version: string, arch = process.arch, digest?: string) {
  return `${version}-${arch}${digest ? `-${digest}` : ""}`.replace(/[^a-zA-Z0-9._-]/g, "-")
}

export function runningStages(version: string, digest?: string) {
  // An x64 and an ARM64 Desktop share the same Windows userData and local service.
  const architectures = process.platform === "win32" ? (["x64", "arm64"] as const) : [process.arch]
  return architectures.map((arch) => stageName(version, arch, digest))
}
