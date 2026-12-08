import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { eventColumns, eventFields, laneSegments, sessionEvents, windowStart } from "./events"

const history: SessionMessageInfo[] = [
  { type: "user", id: "ask", text: "Read the fixture", time: { created: 100 } },
  {
    type: "assistant",
    id: "reply",
    agent: "general",
    model: { id: "local", providerID: "fixture" },
    time: { created: 110, completed: 180 },
    content: [
      {
        type: "tool",
        id: "first",
        name: "read",
        time: { created: 112, ran: 115, completed: 135 },
        state: { status: "error", input: { path: "missing" }, error: { type: "NotFound", message: "fixture missing" } },
      },
      { type: "text", text: "Alternate path found" },
    ],
  },
  { type: "idle", id: "stop", time: { created: 181 }, outcome: "succeeded" },
  { type: "user", id: "again", text: "Continue", time: { created: 201 } },
]

describe("trajectory", () => {
  test("keeps stable session-scoped keys, recorded timings and turn boundaries", () => {
    const rows = sessionEvents("parent", history)
    expect(rows.map((e) => [e.kind, e.turn, e.start])).toEqual([
      ["user", 1, 100],
      ["assistant", 1, 110],
      ["tool", 1, 112],
      ["idle", 1, 181],
      ["user", 2, 201],
    ])
    expect(rows[2].status).toBe("error")
    expect(rows[2].end).toBe(135)
    expect(eventFields(rows[2])).toEqual([
      { label: "payload", value: JSON.stringify({ path: "missing" }, null, 2) },
      { label: "error", value: JSON.stringify({ type: "NotFound", message: "fixture missing" }, null, 2) },
    ])
    expect(sessionEvents("child", history)[2].key).not.toBe(rows[2].key)
  })
  test("time scale shows overlapping work and keeps open events at their start", () => {
    const records = sessionEvents("parent", history)
    const open = { ...records[2], key: "open", end: undefined }
    const timeline = eventColumns([records[0], records[1], records[2], open, records[4]], 50, "time")
    expect(timeline.some((c) => c.model.includes(records[1].key) && c.tools.includes(records[2].key))).toBe(true)
    expect(timeline.filter((c) => c.tools.includes("open"))).toHaveLength(1)
    expect(timeline.at(-1)?.input).toContain(records[4].key)
    expect(eventColumns([], 20, "time")).toEqual([])
  })
  test("dense sequence buckets preserve every call and timestamp ties", () => {
    const rows = sessionEvents("parent", history).map((row) => ({ ...row, start: 100, end: 100 }))
    const groups = eventColumns(rows, 2)
    expect(groups).toHaveLength(2)
    expect(groups.flatMap((c) => [...c.input, ...c.model, ...c.tools]).sort()).toEqual(rows.map((e) => e.key).sort())
    expect(eventColumns(rows, 4, "time")[0].tools).toContain(rows[2].key)
  })
  test("only adjacent cells with identical active calls merge into a duration bar", () => {
    const empty = { input: [], model: [] }
    const cells = [["a"], ["a"], ["a", "b"], [], ["a"]].map((tools) => ({ ...empty, tools }))
    expect(laneSegments(cells, "tools")).toEqual([
      { start: 0, span: 2, keys: ["a"] },
      { start: 2, span: 1, keys: ["a", "b"] },
      { start: 4, span: 1, keys: ["a"] },
    ])
  })
  test("a terminal turn closes an interrupted step without inventing its completion time", () => {
    const rows = sessionEvents("s", [
      {
        id: "a",
        type: "assistant",
        time: { created: 1 },
        agent: "general",
        model: { id: "x", providerID: "local" },
        content: [],
      },
      { id: "b", type: "idle", outcome: "interrupted", time: { created: 3 } },
    ])
    expect(rows[0].status).toBe("interrupted")
    expect(rows[0].end).toBeUndefined()
  })
  test("pins the reader across prepends and follows the last full window when unpinned", () => {
    const rows = sessionEvents("p", history)
    expect(windowStart(rows, "", 3)).toBe(2)
    expect(windowStart(rows, rows[1].key, 3)).toBe(1)
    expect(windowStart([rows[0], ...rows], rows[1].key, 3)).toBe(2)
  })
  test("old transcripts identify input groups and keep the original delegation tool name", () => {
    const assistant = history[1]
    if (assistant.type !== "assistant" || assistant.content[0].type !== "tool") throw Error("fixture")
    const old = { ...assistant, content: [{ ...assistant.content[0], name: "task" }] }
    const events = sessionEvents("s", [history[0], old, history[3]])
    expect(events.map((e) => [e.kind, e.turn, e.inputGroup])).toEqual([
      ["user", 1, true],
      ["assistant", 1, true],
      ["dispatch", 1, true],
      ["user", 2, true],
    ])
    expect(events[2].call?.name).toBe("task")
  })
})
