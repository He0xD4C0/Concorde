import { expect } from "bun:test"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Session } from "@opencode/core/session"
import { SessionStore } from "@opencode/core/session/store"
import { Tool } from "@opencode/core/tool"
import { ExecutorBrowser } from "@opencode/core/tool/plugin/executor-browser"
import { Effect, Fiber, Layer, Stream } from "effect"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity, toolNodeReplacements } from "./lib/tool"

const parentID = Session.ID.make("ses_browser_primary")
const sessionID = Session.ID.make("ses_browser_executor")
const executor = { id: sessionID, parentID } as Session.Info
const it = testEffect(AppNodeBuilder.build(Tool.node, [
  ...toolNodeReplacements(),
  SessionStore.node.replace(Layer.mock(SessionStore.Service, {
    get: (id) => Effect.succeed(id === sessionID ? executor : undefined),
  })),
]))

if (process.env.CONCORDE_BROWSER_EXECUTABLE) {
  it.live("navigates, captures PNG, and can reopen a closed executor browser", () =>
    Effect.gen(function* () {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: async (request) => {
            const pathname = new URL(request.url).pathname
            if (pathname === "/slow") {
              entered.resolve()
              await release.promise
            }
            const next = pathname === "/next"
            return new Response(next ? "<title>Next</title><h1>Next page</h1>" : '<title>Start</title><a href="/next">Next page</a>', {
              headers: { "content-type": "text/html" },
            })
          },
        })),
        (value) => Effect.promise(() => value.stop(true)),
      )
      yield* registerToolPlugin(ExecutorBrowser.Plugin, { event: { subscribe: () => Stream.never } }).pipe(
        Effect.provide(Layer.mock(Session.Service, {
          get: () => Effect.succeed(executor),
          revert: {
            stage: () => Effect.die("Unexpected session revert"),
            clear: () => Effect.die("Unexpected session revert"),
            commit: () => Effect.die("Unexpected session revert"),
          },
        })),
      )
      const registry = yield* Tool.Service
      const call = (input: Record<string, unknown>) => executeTool(registry, {
        sessionID,
        ...toolIdentity,
        call: { type: "tool-call", id: "call_browser", name: "executor_browser", input },
      }, { role: "executor" })
      const navigate = () => call({ action: "navigate", url: server.url.href })
      const start = yield* navigate()
      expect(start.status).toBe("completed")
      const snapshot = start.content?.[0]
      if (snapshot?.type !== "text") throw new Error("Expected a browser snapshot")
      const link = JSON.parse(snapshot.text).nodes.find((node: { role: string }) => node.role === "link")
      expect(link.name).toBe("Next page")
      expect((yield* call({ action: "click", ref: link.ref })).status).toBe("completed")
      const screenshot = (yield* call({ action: "screenshot" })).content?.[0]
      if (screenshot?.type !== "file") throw new Error("Expected a screenshot attachment")
      expect(screenshot.mime).toBe("image/png")
      expect(Buffer.from(screenshot.uri.split(",")[1]!, "base64").subarray(0, 8).toString("hex"))
        .toBe("89504e470d0a1a0a")
      expect((yield* call({ action: "close" })).status).toBe("completed")
      expect((yield* navigate()).status).toBe("completed")
      const slow = yield* call({ action: "navigate", url: new URL("/slow", server.url).href }).pipe(Effect.forkChild)
      yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("10 seconds"))
      yield* Fiber.interrupt(slow).pipe(Effect.ensuring(Effect.sync(() => release.resolve())))
      expect((yield* navigate()).status).toBe("completed")
    }),
    30_000,
  )
}
