import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { FileAccess } from "@opencode/core/file-access"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { AbsolutePath } from "@opencode/core/schema"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { location } from "./fixture/location"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { fileToolSessions, toolIdentity } from "./lib/tool"

const invocation = {
  ...toolIdentity,
  sessionID: Session.ID.make("ses_file_access"),
  id: Tool.CallID.make("call-read"),
}
const slash = (file: string) => file.replaceAll("\\", "/")

function provide(requests: Permission.AssertInput[], access: "full" | "workspace", denyRead = false) {
  const authorize = permissionLayer({
    assert: (input) => Effect.gen(function* () {
      requests.push(input)
      if (denyRead && input.action === "read")
        yield* new Permission.BlockedError({ rules: [], permission: input.action, resources: input.resources })
    }),
  })
  return Effect.provide(Layer.unwrap(Effect.map(tmpdirScoped(), (tmp) => {
    const active = location({ directory: AbsolutePath.make(tmp.path) })
    return AppNodeBuilder.build(LayerNode.group([FileAccess.node, Location.node]), [
      Location.node.replace(Layer.succeed(Location.Service, active)),
      fileToolSessions(invocation.sessionID, tmp.path, "primary", access),
      Permission.node.replace(authorize),
    ])
  })))
}

describe("FileAccess.authorizeRead", () => {
  it.live("returns an absolute target and preserves invocation identity on the read assertion", () => {
    const requests: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const location = yield* Location.Service
      const target = yield* access.authorizeRead("src/../README.md", invocation)
      const absolute: AbsolutePath = target.absolute

      expect(absolute).toBe(AbsolutePath.make(path.join(location.directory, "README.md")))
      expect(target.externalDirectory).toBeUndefined()
      expect(requests).toEqual([
        {
          action: "read",
          resources: ["README.md"],
          save: ["*"],
          sessionID: invocation.sessionID,
          agent: invocation.agent,
          source: { type: "tool", messageID: invocation.messageID, id: invocation.id },
        },
      ])
    }).pipe(provide(requests, "workspace"))
  })

  it.live("checks read permission on external files with full access", () => {
    const requests: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const target = yield* access.authorizeRead("../notes.txt", invocation)

      expect(requests).toMatchObject([
        { action: "read", resources: [slash(target.absolute)] },
      ])
      for (const request of requests) {
        expect(request).toMatchObject({
          sessionID: invocation.sessionID,
          agent: invocation.agent,
          source: { type: "tool", messageID: invocation.messageID, id: invocation.id },
        })
      }
    }).pipe(provide(requests, "full"))
  })

  for (const mode of ["workspace", "full"] as const) {
    it.live(`propagates a denied external read in ${mode} mode`, () => {
      const requests: Permission.AssertInput[] = []
      return Effect.gen(function* () {
        const access = yield* FileAccess.Service
        const error = yield* access.authorizeRead("../notes.txt", invocation).pipe(Effect.flip)

        expect(error).toBeInstanceOf(Permission.BlockedError)
        expect(requests.map((request) => request.action)).toEqual(mode === "workspace" ? [] : ["read"])
      }).pipe(provide(requests, mode, true))
    })
  }

  it.live("checks each recovered sibling's read permission with full access", () => {
    const requests: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const requested = yield* access.authorizeRead("../report final.txt", invocation)
      const recovered = yield* access.authorizeRead("../report\u202ffinal.txt", invocation, { siblingOf: requested })
      yield* access.authorizeRead("../notes.txt", invocation)

      expect(requests.map((request) => request.action)).toEqual(["read", "read", "read"])
      expect(requests[1].resources).toEqual([slash(recovered.absolute)])
    }).pipe(provide(requests, "full"))
  })

  it.live("rejects an external path supplied as a recovery candidate in workspace mode", () => {
    const requests: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const requested = yield* access.authorizeRead("README.md", invocation)
      const denied = yield* access.authorizeRead("../notes.txt", invocation, { siblingOf: requested }).pipe(Effect.flip)

      expect(denied).toBeInstanceOf(Permission.BlockedError)
      expect(requests.map((request) => request.action)).toEqual(["read"])
    }).pipe(provide(requests, "workspace"))
  })

  it.live("keeps repository boundaries when resolving external files and rejects a mixed workspace batch", () => {
    const requests: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const external = yield* tmpdirScoped()
      const git = path.join(external.path, "git")
      const hg = path.join(external.path, "hg")
      yield* Effect.promise(async () => {
        await fs.mkdir(path.join(git, ".git"), { recursive: true })
        await fs.mkdir(path.join(git, "nested"))
        await fs.mkdir(path.join(hg, ".hg"), { recursive: true })
        await fs.mkdir(path.join(hg, "nested"))
      })
      const access = yield* FileAccess.Service
      const first = yield* access.resolve({ path: path.join(git, "nested", "a.txt"), kind: "file" })
      const second = yield* access.resolve({ path: path.join(git, "nested", "b.txt"), kind: "file" })
      const third = yield* access.resolve({ path: path.join(hg, "nested", "c.txt"), kind: "file" })
      const internal = yield* access.resolve({ path: "README.md" })
      expect(first.externalDirectory?.save).toBe(slash(path.join(git, "*")))
      expect(third.externalDirectory?.save).toBe(slash(path.join(hg, "*")))
      yield* access.authorizeExternal([internal], invocation)
      const denied = yield* access.authorizeExternal([internal, first, second, third], invocation).pipe(Effect.flip)
      expect(denied).toBeInstanceOf(Permission.BlockedError)
      expect(requests).toEqual([])
    }).pipe(provide(requests, "workspace"))
  })
})
