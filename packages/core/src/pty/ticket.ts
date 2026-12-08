export * as PtyTicket from "./ticket.js"

import type { Workspace } from "@opencode/schema/workspace"
import { PtyTicket } from "@opencode/schema/pty-ticket"
import type { Pty } from "@opencode/schema/pty"
import { Cache, Context, Duration, Effect, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"

const DEFAULT_TTL = Duration.seconds(60)
const CAPACITY = 10_000

export const ConnectToken = PtyTicket.ConnectToken

// A ticket authorizes one upgrade to one target: a PTY, or a client MCP connection by client name.
export type Target =
  | { readonly ptyID: Pty.ID; readonly mcpClient?: never }
  | { readonly mcpClient: string; readonly ptyID?: never }

export type Scope = Target & {
  readonly directory?: string
  readonly workspaceID?: Workspace.ID
}

type Stored = {
  readonly target: string
  readonly directory?: string
  readonly workspaceID?: Workspace.ID
  readonly valid?: () => boolean
}

export interface Interface {
  issue(input: Scope, valid?: () => boolean): Effect.Effect<typeof ConnectToken.Type>
  consume(input: Scope & { readonly ticket: string }): Effect.Effect<boolean>
  redeem(input: Scope & { readonly ticket: string }): Effect.Effect<{ readonly valid?: () => boolean } | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/PtyTicket") {}

function stored(scope: Scope): Stored {
  return {
    target: scope.ptyID !== undefined ? `pty:${scope.ptyID}` : `mcp:${scope.mcpClient}`,
    directory: scope.directory,
    workspaceID: scope.workspaceID,
  }
}

function matches(record: Stored, input: Stored) {
  return (
    record.target === input.target && record.directory === input.directory && record.workspaceID === input.workspaceID
  )
}

// Tickets are inserted via Cache.set and removed atomically via invalidateWhen. The lookup is
// never invoked; it dies if it ever is, which would signal a misuse of the Service interface.
const noLookup = () => Effect.die(new Error("PtyTicket cache must be used via set/invalidateWhen, never get"))

// Visible for tests so the TTL can be shortened. Production uses `layer` with the default TTL.
export const make = (ttl: Duration.Input = DEFAULT_TTL) =>
  Effect.gen(function* () {
    const cache = yield* Cache.make<string, Stored>({ capacity: CAPACITY, lookup: noLookup, timeToLive: ttl })
    const expiresIn = Math.max(1, Math.round(Duration.toSeconds(Duration.fromInputUnsafe(ttl))))
    const redeem = Effect.fn("PtyTicket.redeem")(function* (input: Scope & { readonly ticket: string }) {
      let matched: Stored | undefined
      const consumed = yield* Cache.invalidateWhen(cache, input.ticket, (record) => {
        if (!matches(record, stored(input))) return false
        matched = record
        return true
      })
      return consumed && matched && matched.valid?.() !== false ? matched : undefined
    })
    return Service.of({
      issue: Effect.fn("PtyTicket.issue")(function* (input, valid) {
        const ticket = crypto.randomUUID()
        yield* Cache.set(cache, ticket, { ...stored(input), valid })
        return { ticket, expires_in: expiresIn }
      }),
      consume: (input) => Effect.map(redeem(input), (record) => record !== undefined),
      redeem,
    })
  })

const layer = Layer.effect(Service, make())

export const node = makeGlobalNode({ service: Service, layer: layer, deps: [] })
