import { readFileSync } from "node:fs"
import path from "node:path"
import { app } from "electron"
import type { Endpoint } from "@opencode/client/service"
import { CHANNEL } from "../constants"
import { readBundledCliSha256 } from "./cli-stage"

// The main thread idles between showing the first window and evaluating the main bundle, waiting
// for the renderer's asset requests. That slot is long enough to find out whether a compatible
// background service is already running, so the renderer's first data request is not the first
// moment anyone asks. The probe only looks; a service that has to be started waits for the layers,
// which set the environment the CLI expects.
let probe: Promise<Endpoint | undefined> | undefined

export function startSidecarProbe() {
  if (!app.isPackaged) return
  const version = CHANNEL === "beta" ? undefined : bundledVersion()

  if (version === "") return
  probe = (async () => {
    const requireDigest = process.platform === "win32" && CHANNEL === "prod"
    const binarySha256 = requireDigest ? readBundledCliSha256(process.resourcesPath) : undefined
    if (requireDigest && !binarySha256) return undefined
    const { Service, fallback } = await import("@opencode/client/service")
    return Service.discover({ file: desktopServiceFile(fallback()), version, binarySha256 })
  })().catch(() => undefined)
}

export function desktopServiceFile(defaultFile: string) {
  if (process.env.OPENCODE_DESKTOP_SERVER_CHANNEL === "local")
    return path.join(path.dirname(defaultFile), "service-local.json")
}

/** The probe's result, once: a later connect must not adopt a service that may have exited since boot. */
export function takeSidecarProbe() {
  const result = probe ?? Promise.resolve(undefined)
  probe = undefined

  return result
}

function bundledVersion() {
  try {
    return readFileSync(path.join(process.resourcesPath, "opencode-cli.version"), "utf8").trim()
  } catch {
    return ""
  }
}
