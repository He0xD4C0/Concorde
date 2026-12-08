import { expect } from "bun:test"
import { OpenCode, type SessionMessageInfo } from "@opencode/client"
import { Session } from "@opencode/schema/session"
import { Global } from "@opencode/util/global"
import * as CommandTranscript from "../../core/src/session/command-transcript"
import { Effect } from "effect"
import path from "node:path"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const messages: SessionMessageInfo[] = [
  { id: "msg_z", type: "user", text: "First request", time: { created: 300 } },
  {
    id: "msg_assistant",
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "test" },
    content: [{ type: "text", text: "First answer" }],
    finish: "stop",
    time: { created: 400, completed: 500 },
  },
  { id: "msg_b", type: "user", text: "Second request", time: { created: 100 } },
  { id: "msg_synthetic", type: "synthetic", text: "Background completion", time: { created: 200 } },
  {
    id: "msg_compaction",
    type: "compaction",
    status: "completed",
    reason: "manual",
    summary: "Conversation summary",
    time: { created: 700 },
  },
  { id: "msg_x", type: "user", text: "Third request", time: { created: 600 } },
  { id: "msg_system", type: "system", text: "Updated instructions", time: { created: 800 } },
  { id: "msg_a", type: "user", text: "Fourth request", time: { created: 500 } },
  { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 900 } },
]

const setup = Effect.gen(function* () {
  const handler = yield* ServerFetch.make({
    app: { version: "test" },
    database: { path: ":memory:" },
    config: { project: false },
    models: { fetch: false },
    fs: { filewatcher: false },
  })
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: Object.assign((input: string | URL | Request, init?: RequestInit) => handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })
  const session = yield* Effect.promise(async () => {
    const template = await api.session.create({ title: "Message filtering" })
    return api.experimental.session.import({ info: { ...template, id: Session.ID.create() }, messages })
  })
  return { api, handler, sessionID: session.id }
})

it.live("reads an existing shell transcript by its owning message and byte offset", () =>
  Effect.gen(function* () {
    const { api, handler, sessionID } = yield* setup
    const { path: directory } = yield* tmpdirScoped()
    const source = path.join(directory, "output.txt")
    const id = Session.ID.create()
    const messageID = "msg_shell_transcript"
    const callID = "call_shell_transcript"
    const text = "x".repeat(4095) + "🛠" + "中段及尾标"
    yield* Effect.promise(async () => {
      const template = await api.session.create({ title: "Shell transcript" })
      await api.experimental.session.import({
        info: { ...template, id },
        messages: [{ ...messages[1]!, type: "assistant", id: messageID, agent: "build", time: { created: 300, completed: 500 },
          model: { providerID: "test", id: "test" },
          content: [{ type: "tool", id: callID, name: "shell", executed: true, time: { created: 310 },
            state: { status: "completed", input: {}, content: [{ type: "text", text: "Preview" }], metadata: { truncated: true } } }],
        }],
      })
      await Bun.write(source, text)
    })
    yield* Effect.addFinalizer(() => Effect.promise(() => CommandTranscript.remove(Global.Path.data, id)))
    yield* CommandTranscript.archive(Global.Path.data, { sessionID: id, assistantMessageID: messageID, callID }, source)
    yield* Effect.promise(async () => {
      const input = { sessionID: id, messageID, callID }
      const first = await api.message.toolOutput(input)
      expect(first.nextOffset).toBe(4099)
      const last = await api.message.toolOutput({ ...input, offset: first.nextOffset! })
      expect(first.text + last.text).toBe(text)
      expect(last.nextOffset).toBeNull()
      const exported = await api.experimental.session.export({ sessionID: id })
      expect(exported.messages[0]).toMatchObject({ content: [{ state: { metadata: { concordeFullText: text } } }] })
      const fork = await api.session.fork({ sessionID: id })
      const forked = await api.message.list({ sessionID: fork.id })
      const forkInput = { sessionID: fork.id, messageID: forked.data[0]!.id, callID }
      const forkFirst = await api.message.toolOutput(forkInput)
      const forkLast = await api.message.toolOutput({ ...forkInput, offset: forkFirst.nextOffset! })
      expect(forkFirst.text + forkLast.text).toBe(text)
      expect((await handler(new Request(`http://opencode.local/api/session/${sessionID}/message/${messageID}/tool/${callID}/output`))).status).toBe(404)
    })
  }).pipe(Effect.scoped),
)

it.live("filters message types before paginating in either direction through the generated client", () =>
  Effect.gen(function* () {
    const fixture = yield* setup
    yield* Effect.promise(async () => {
      const input = { sessionID: fixture.sessionID, type: "user", limit: 2 } as const
      // Omission retains the full transcript, in durable sequence rather than timestamp or ID order.
      expect(
        (await fixture.api.message.list({ sessionID: fixture.sessionID })).data.map((message) => message.id),
      ).toEqual(messages.toReversed().map((message) => message.id))
      for (const order of ["asc", "desc"] as const) {
        const ids = order === "asc" ? ["msg_z", "msg_b", "msg_x", "msg_a"] : ["msg_a", "msg_x", "msg_b", "msg_z"]
        const first = await fixture.api.message.list({ ...input, order })
        expect(first.data.map((message) => message.id)).toEqual(ids.slice(0, 2))
        if (!first.cursor.next) throw new Error("Expected a next cursor")
        const second = await fixture.api.message.list({ ...input, cursor: first.cursor.next })
        expect(second.data.map((message) => message.id)).toEqual(ids.slice(2))
        if (!second.cursor.previous || !second.cursor.next) throw new Error("Expected previous and next cursors")
        const previous = await fixture.api.message.list({ ...input, cursor: second.cursor.previous })
        expect(previous.data).toEqual(first.data)
        const end = await fixture.api.message.list({ ...input, cursor: second.cursor.next })
        expect(end).toEqual({ data: [], cursor: { previous: null, next: null } })
      }
      expect((await fixture.api.message.list({ sessionID: fixture.sessionID, type: "compaction" })).data).toEqual([
        messages[4],
      ])
      expect(
        (await fixture.api.message.list({ sessionID: fixture.sessionID, type: "assistant", limit: 1 })).data,
      ).toEqual([messages[1]])
      expect((await fixture.api.message.list({ sessionID: fixture.sessionID, type: "idle" })).data).toEqual([
        messages[8],
      ])
      expect((await fixture.api.message.list({ sessionID: fixture.sessionID, type: "shell" })).data).toEqual([])
    })
  }),
)

it.live("rejects unknown message type filters at the HTTP boundary", () =>
  Effect.gen(function* () {
    const fixture = yield* setup
    yield* Effect.promise(async () => {
      for (const type of ["unknown", "tool", "User", ""]) {
        const response = await fixture.handler(
          new Request(`http://opencode.local/api/session/${fixture.sessionID}/message?type=${type}`),
        )
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ _tag: "InvalidRequestError" })
      }
    })
  }),
)

it.live("pages full tool output from imported history without expanding message responses", () =>
  Effect.gen(function* () {
    const { api, handler, sessionID } = yield* setup
    yield* Effect.promise(async () => {
      const messageID = "msg_imported_output"
      const callID = "call_imported_output"
      const text = "x".repeat(4095) + "😀" + "private tail"
      const imported = await api.experimental.session.import({
        info: { ...(await api.session.create({ title: "Imported output" })), id: Session.ID.create() },
        messages: [
          {
            ...messages[1]!,
            id: messageID,
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "test" },
            time: { created: 300, completed: 500 },
            content: [
              {
                type: "tool",
                id: callID,
                name: "read",
                executed: false,
                time: { created: 310, completed: 400 },
                state: {
                  status: "completed",
                  input: {},
                  content: [{ type: "text", text: "Preview" }],
                  metadata: { truncated: true, concordeFullText: text },
                },
              },
            ],
          },
        ],
      })
      const input = { sessionID: imported.id, messageID, callID }
      const history = await api.message.list({ sessionID: imported.id })
      expect(JSON.stringify(history)).not.toContain("private tail")
      expect(history.data[0]).toMatchObject({ content: [{ state: { metadata: { concordeOutputStored: true } } }] })
      const first = await api.message.toolOutput(input)
      expect(first).toEqual({ text: "x".repeat(4095) + "😀", total: Buffer.byteLength(text), nextOffset: 4099 })
      const last = await api.message.toolOutput({ ...input, offset: 4099 })
      expect(last).toEqual({ text: "private tail", total: Buffer.byteLength(text), nextOffset: null })
      const exported = await api.experimental.session.export({ sessionID: imported.id })
      expect(exported.messages[0]).toMatchObject({ content: [{ state: { metadata: { concordeFullText: text } } }] })
      const sanitized = await api.experimental.session.export({ sessionID: imported.id, sanitize: true })
      expect(JSON.stringify(sanitized)).not.toContain("private tail")

      const url = (session: string) =>
        `http://opencode.local/api/session/${session}/message/${messageID}/tool/${callID}/output`
      expect((await handler(new Request(url(sessionID)))).status).toBe(404)
      expect((await handler(new Request(url(imported.id) + "?offset=-1"))).status).toBe(400)
    })
  }),
)
