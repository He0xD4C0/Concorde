export * as ServerAuth from "./auth"

import { Context, Layer, Option, Redacted } from "effect"
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Global } from "@opencode/util/global"

export type DecodedCredentials = {
  readonly username: string
  readonly password: Redacted.Redacted
}

export type Info = {
  readonly password: Option.Option<string>
  readonly username: string
  readonly issuer?: string
  readonly stateDir?: string
}

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

export class Config extends Context.Service<Config, Info>()("@opencode/ServerAuthConfig") {
  static configLayer(input: Pick<Info, "password" | "issuer" | "stateDir">) {
    return Layer.succeed(this, this.of({ ...input, username: "opencode" }))
  }

  static get layer() {
    return this.configLayer({ password: Option.none() })
  }
}

export function required(config: Info) {
  return Option.isSome(config.password) && config.password.value !== ""
}

export type Grant = { id: string; client: string; issuedAt: number; expiresAt: number }

const idPattern = /^[a-f0-9]{32}$/
const tokenPattern = /^cc1\.([a-f0-9]{32})\.(\d{1,11})\.([A-Za-z0-9_-]{43})$/
const digest = (text: string) => createHash("sha256").update(text).digest()

export function isOwner(credentials: DecodedCredentials, config: Info) {
  return required(config) && Option.isSome(config.password) && credentials.username === config.username &&
    timingSafeEqual(digest(Redacted.value(credentials.password)), digest(config.password.value))
}

export function authorized(credentials: DecodedCredentials, config: Info) {
  return credentials.username === config.username &&
    (isOwner(credentials, config) || verifySession(Redacted.value(credentials.password), config))
}

function directory(config: Info) {
  return join(config.stateDir ?? Global.Path.state, "paired-clients", digest(config.issuer ?? "embedded").toString("hex"))
}

function sign(password: string, config: Info, id: string, expires: string) {
  const key = createHmac("sha256", password).update("concorde-pairing-v2").digest()
  return createHmac("sha256", key).update(JSON.stringify([config.issuer ?? "embedded", id, expires])).digest("base64url")
}

export function issueSession(config: Info, now = Date.now(), client = "Client") {
  if (Option.isNone(config.password) || !required(config)) return
  const dir = directory(config)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const id = randomBytes(16).toString("hex")
  const issuedAt = Math.floor(now / 1000)
  const expiresAt = issuedAt + SESSION_TTL_SECONDS
  const label = client.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 160) || "Client"
  const grant: Grant = { id, client: label, issuedAt, expiresAt }
  const file = join(dir, id + ".json")
  const temporary = file + ".tmp"
  try {
    writeFileSync(temporary, JSON.stringify(grant), { mode: 0o600, flag: "wx" })
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
  return ["cc1", id, expiresAt, sign(config.password.value, config, id, String(expiresAt))].join(".")
}

export function verifySession(token: string, config: Info, now = Date.now()) {
  if (Option.isNone(config.password) || !required(config)) return false
  const match = tokenPattern.exec(token)
  if (!match || Number(match[2]) * 1000 <= now) return false
  const expected = sign(config.password.value, config, match[1], match[2])
  return timingSafeEqual(Buffer.from(expected), Buffer.from(match[3])) && existsSync(join(directory(config), match[1] + ".json"))
}

export function listGrants(config: Info, now = Date.now()): Grant[] {
  const dir = directory(config)
  if (!existsSync(dir)) return []
  const results: Grant[] = []
  for (const name of readdirSync(dir)) {
    if (!/^[a-f0-9]{32}\.json$/.test(name)) continue
    const file = join(dir, name)
    try {
      const grant: Grant = JSON.parse(readFileSync(file, "utf8"))
      if (!grant || grant.id !== name.slice(0, -5) || typeof grant.client !== "string" ||
        !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt)) continue
      if (grant.expiresAt * 1000 <= now) rmSync(file, { force: true })
      else results.push(grant)
    } catch (err) {
      if (!(err instanceof SyntaxError || (err instanceof Error && "code" in err && err.code === "ENOENT"))) throw err
    }
  }
  return results.sort((a, b) => b.issuedAt - a.issuedAt || a.id.localeCompare(b.id))
}

export function revokeGrant(config: Info, id: string) {
  if (!idPattern.test(id)) return false
  try {
    unlinkSync(join(directory(config), id + ".json"))
    return true
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false
    throw err
  }
}

// Browsers share cookies across ports on the same host, so the name carries the port to keep local servers apart.
export function sessionCookieName(host: string | undefined) {
  const port = URL.parse(`http://${host ?? ""}`)?.port
  return port ? `opencode_session_${port}` : "opencode_session"
}

