import type { PromptResponse } from "@agentclientprotocol/sdk"
import { expect, test } from "bun:test"
import { Schema } from "effect"
import path from "node:path"
import { createAcpFixture, expectOk, initialize, newSession, toolCallStream } from "./subprocess"

const modelRequest = Schema.decodeUnknownSync(Schema.Struct({ messages: Schema.Array(Schema.Unknown) }))
const sessionUpdate = Schema.decodeUnknownSync(Schema.Struct({ update: Schema.Record(Schema.String, Schema.Unknown) }))

const windows = process.platform === "win32"
const shellCommand = windows ? "Set-Content acp-shell-marker ran" : "echo ran > acp-shell-marker"

test("rejects a background shell requested directly by the primary and keeps the ACP session usable", async () => {
  await using fixture = await createAcpFixture({
    respond(request) {
      const last = JSON.stringify(modelRequest(request).messages.at(-1))
      if (last.includes("run a background shell"))
        return toolCallStream("call_shell", "shell", { command: shellCommand, description: "Write marker", background: true })
      if (last.includes("follow up")) return "follow-up reply"
      return "shell unavailable"
    },
  })
  const acp = fixture.spawn()
  await initialize(acp)
  const { sessionId } = await newSession(acp, fixture.home)
  const prompt = (text: string) =>
    acp.request<PromptResponse>("session/prompt", { sessionId, prompt: [{ type: "text", text }] }).then(expectOk)
  const update = (description: string, match: (update: Record<string, unknown>) => boolean) =>
    acp
      .waitForMessage(
        (message) => message.method === "session/update" && match(sessionUpdate(message.params).update),
        description,
      )
      .then((message) => sessionUpdate(message.params).update)
  const chunk = (text: string) =>
    update(
      `the "${text}" agent_message_chunk`,
      (item) => item.sessionUpdate === "agent_message_chunk" && JSON.stringify(item).includes(text),
    )

  expect((await prompt("run a background shell")).stopReason).toBe("end_turn")
  await chunk("shell unavailable")
  await update(
    "the failed primary shell call",
    (item) => item.toolCallId === "call_shell" && item.status === "failed",
  )
  expect(await Bun.file(path.join(fixture.home, "acp-shell-marker")).exists()).toBe(false)

  expect((await prompt("follow up")).stopReason).toBe("end_turn")
  await chunk("follow-up reply")
}, 60_000)

test("streams the parent's response to a subagent report after end_turn", async () => {
  const child = Promise.withResolvers<string>()
  const resumed = Promise.withResolvers<void>()
  await using fixture = await createAcpFixture({
    respond(request) {
      const last = JSON.stringify(modelRequest(request).messages.at(-1))
      if (last.includes(String.raw`<background-result kind=\"subagent\" `) && last.includes("child result")) {
        resumed.resolve()
        return "parent reaction"
      }
      if (last.includes("run the child"))
        return toolCallStream("call_child", "subagent", {
          agent: "general",
          description: "Background task",
          prompt: "work in child session",
        })
      if (last.includes("work in child session")) return child.promise
      return "launched"
    },
  })
  const acp = fixture.spawn()
  await initialize(acp)
  const { sessionId } = await newSession(acp, fixture.home)
  const response = expectOk(
    await acp.request<PromptResponse>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "run the child" }],
    }),
  )
  expect(response.stopReason).toBe("end_turn")
  child.resolve("child result")
  await resumed.promise
  const message = await acp.waitForMessage(
    (message) => message.method === "session/update" && JSON.stringify(message.params).includes("parent reaction"),
    "the resumed parent's agent_message_chunk",
  )
  expect(message.params).toMatchObject({
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "parent reaction" } },
  })
}, 60_000)
