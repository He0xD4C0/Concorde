export * as SessionSearchTools from "./session-search.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Tool } from "@opencode/schema/tool"
import { Effect, Schema } from "effect"
import { Session } from "../../session.js"
import { SessionMessage } from "../../session/message.js"
import { SessionStore } from "../../session/store.js"
import { Shell } from "../../shell.js"
import { toolFailure } from "../runtime.js"

const offset = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
const options = { namespace: "opencode.session", codemode: false } as const

export const directChild = Effect.fnUntraced(function* (sessions: Session.Interface, caller: Session.ID, target: Session.ID) {
  const [parent, child] = yield* Effect.all([sessions.get(caller), sessions.get(target)]).pipe(
    Effect.mapError(() => new ToolFailure({ message: "No such direct executor" })),
  )
  if (parent.parentID || child.parentID !== parent.id || child.projectID !== parent.projectID)
    return yield* new ToolFailure({ message: "No such direct executor" })
  return child
})

function filesOf(message: SessionMessage.Info): Tool.FileContent[] {
  if (message.type === "user") return (message.files ?? []).map(file => ({
    type: "file", mime: file.mime, name: file.name, uri: "data:" + file.mime + ";base64," + file.data,
  }))
  if (message.type !== "assistant") return []
  return message.content.flatMap(part =>
    part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")
      ? (part.state.content ?? []).flatMap(file => file.type === "file" ? [file] : []) : [])
}

function page(text: string, start = 0) {
  const end = Math.min(text.length, start + 4096)
  return { content: JSON.stringify({ text: text.slice(start, end), nextOffset: end < text.length ? end : null, total: text.length }) }
}

export const Plugin = {
  id: "opencode.tool.session-search",
  effect: Effect.fn("SessionSearchTools.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const store = yield* SessionStore.Service
    const shell = yield* Shell.Service
    const messageOf = Effect.fnUntraced(function* (caller: Session.ID, id: Session.ID, messageID: SessionMessage.ID) {
      yield* directChild(sessions, caller, id)
      const message = yield* sessions.message({ sessionID: id, messageID })
      if (!message) return yield* new ToolFailure({ message: "Message not found in this executor" })
      return message
    })

    yield* ctx.tool.transform(editor => {
      editor.add({
        name: "children", options,
        description: "List your direct executors and their current status.",
        input: Schema.Struct({ offset }),
        execute: (input, caller) => Effect.gen(function* () {
          const parent = yield* sessions.get(caller.sessionID)
          if (parent.parentID) return yield* new ToolFailure({ message: "Only a primary session can list executors" })
          const children = yield* store.list({ parentID: parent.id, project: parent.projectID, order: "asc" })
          const active = yield* sessions.active
          const start = input.offset ?? 0
          return { content: JSON.stringify({
            children: children.slice(start, start + 25).map(child => ({
              id: child.id, title: child.title, model: child.model, status: active.has(child.id) ? "running" : child.outcome ?? "idle",
            })), nextOffset: start + 25 < children.length ? start + 25 : null,
          }) }
        }).pipe(Effect.mapError(toolFailure("Unable to list executors"))),
      })
      editor.add({
        name: "read", options,
        description: "List executor messages with after, or read a raw message by messageID. Use offset for long messages and callID for full tool output.",
        input: Schema.Struct({ sessionID: Session.ID, after: Schema.optionalKey(SessionMessage.ID), messageID: Schema.optionalKey(SessionMessage.ID), callID: Schema.optionalKey(Schema.String), offset }),
        execute: (input, caller) => Effect.gen(function* () {
          if (!input.messageID) {
            yield* directChild(sessions, caller.sessionID, input.sessionID)
            const rows = yield* store.messagesWithRefs({ sessionID: input.sessionID, order: "asc", limit: 21,
              ...(input.after ? { cursor: { id: input.after, direction: "next" as const } } : {}),
            })
            return { content: JSON.stringify({ messages: rows.slice(0, 20).map(m => ({ id: m.id, type: m.type })), next: rows.length > 20 ? rows[19].id : null }) }
          }
          const message = yield* messageOf(caller.sessionID, input.sessionID, input.messageID)
          if (!input.callID) return page(JSON.stringify(Schema.encodeSync(SessionMessage.Info)(message)), input.offset)
          const part = message.type === "assistant" ? message.content.find(p => p.type === "tool" && p.id === input.callID) : undefined
          if (part?.type !== "tool") return yield* new ToolFailure({ message: "Tool call not found" })
          if (part.name === "shell") {
            const call = { sessionID: input.sessionID, assistantMessageID: message.id, callID: part.id }
            const archived = yield* store.toolOutput({ sessionID: input.sessionID, messageID: message.id, callID: part.id }, input.offset ?? 0)
            if (archived) return { content: JSON.stringify(archived) }
            const run = yield* shell.byToolCall(call)
            if (run) {
              const out = yield* shell.output(run.id, { cursor: input.offset ?? 0, limit: 4096 })
              return { content: JSON.stringify({ text: out.output, total: out.size, nextOffset: out.cursor < out.size ? out.cursor : null }) }
            }
          }
          const state = part.state
          if (state.status !== "completed" && state.status !== "error") return yield* new ToolFailure({ message: "Tool has no final result yet" })
          if (state.metadata?.concordeOutputStored === true) {
            const archived = yield* store.toolOutput({ sessionID: input.sessionID, messageID: message.id, callID: part.id }, input.offset ?? 0)
            if (!archived) return yield* new ToolFailure({ message: "Full tool output unavailable" })
            return { content: JSON.stringify(archived) }
          }
          const original = state.metadata?.concordeFullText
          return page(typeof original === "string" ? original : (state.content ?? []).flatMap(c => c.type === "text" ? [c.text] : []).join("\n"), input.offset)
        }).pipe(Effect.mapError(toolFailure("Unable to read executor history"))),
      })
      editor.add({
        name: "attachment", options,
        description: "List attachments in an executor message, then pass an index to inspect the original file or image. Supply an offset for a page of the original base64 bytes.",
        input: Schema.Struct({ sessionID: Session.ID, messageID: SessionMessage.ID, index: offset, offset }),
        execute: (input, caller) => Effect.gen(function* () {
          const files = filesOf(yield* messageOf(caller.sessionID, input.sessionID, input.messageID))
          if (input.index === undefined) return { content: JSON.stringify(files.map((f, index) => ({ index, name: f.name, mime: f.mime }))) }
          const file = files[input.index]
          if (!file?.uri.startsWith("data:")) return yield* new ToolFailure({ message: "Attachment bytes unavailable" })
          if (input.offset !== undefined || (!file.mime.startsWith("image/") && file.mime !== "application/pdf"))
            return page(file.uri.slice(file.uri.indexOf(",") + 1), input.offset)
          return { content: [file] }
        }).pipe(Effect.mapError(toolFailure("Unable to read executor attachment"))),
      })
    }).pipe(Effect.orDie)
  }),
}
