import { describe, expect } from "bun:test"
import { DateTime, Effect, Schema } from "effect"
import { Database } from "@opencode/core/database/database"
import { Location } from "@opencode/core/location"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionMessageTable } from "@opencode/core/session/sql"
import { Tool } from "@opencode/core/tool"
import { SessionSearchTools } from "@opencode/core/tool/plugin/session-search"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"
import { makePluginTestLayer } from "./plugin/fixture"

const it = testEffect(makePluginTestLayer())
const encode = Schema.encodeSync(SessionMessage.Info)

describe("direct executor inspection", () => {
  it.effect("exposes history to the owner, isolates sibling supervisors and retains long messages", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const tools = yield* Tool.Service
      const location = yield* Location.Service
      const db = (yield* Database.Service).db
      const caller = yield* sessions.create({ location: { directory: location.directory } })
      const peer = yield* sessions.create({ location: caller.location })
      const child = yield* sessions.create({ parentID: caller.id })
      const targetSession = child.id
      const targetMessage = SessionMessage.ID.create()
      yield* registerToolPlugin(SessionSearchTools.Plugin)
      const message = SessionMessage.User.make({
        id: targetMessage,
        type: "user",
        text: "x".repeat(7000),
        time: { created: DateTime.makeUnsafe(1_700_000_000_000) },
      })
      const { id: _, type, ...data } = encode(message)
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: targetMessage,
          session_id: targetSession,
          type,
          seq: 1,
          time_created: 1_700_000_000_000,
          time_updated: 1_700_000_000_000,
          data,
        })
        .run()
        .pipe(Effect.orDie)
      const input = { sessionID: child.id, messageID: targetMessage, offset: 4096 }
      const call = { type: "tool-call" as const, id: "inspect", name: "opencode_session_read", input }
      const inspect = (sessionID: Session.ID, role: "primary" | "executor") =>
        executeTool(tools, { sessionID, ...toolIdentity, call }, { role })
      const own = yield* inspect(caller.id, "primary")
      expect(own.status).toBe("completed")
      const content = own.content?.[0]
      expect(content?.type === "text" && JSON.parse(content.text).text).toContain("x".repeat(100))
      expect((yield* inspect(peer.id, "primary")).status).toBe("error")
      expect((yield* inspect(child.id, "executor")).status).toBe("error")
      expect(yield* sessions.create({parentID: child.id}).pipe(Effect.flip)).toBeDefined()
    }),
  )
})
