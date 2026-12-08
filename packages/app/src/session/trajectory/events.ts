import type { SessionMessageInfo, SessionMessageAssistantTool } from "@opencode/client/promise"
import type { SessionError } from "@opencode/schema/session-error"

export type Lane = "input" | "model" | "tools"
export type TraceStatus = "recorded" | "streaming" | "running" | "completed" | "error" | "interrupted" | "unclosed"
export type TraceEvent = {
  key: string
  sessionID: string
  turn: number
  inputGroup: boolean
  lane: Lane
  kind: SessionMessageInfo["type"] | "tool" | "dispatch"
  start: number
  end?: number
  status: TraceStatus
  summary: string
  message: SessionMessageInfo
  call?: SessionMessageAssistantTool
}

function firstLine(value: string) {
  return value.trimStart().slice(0, 200).split(/\r?\n/, 1)[0]
}

const assignmentPrefix = "You are a subagent spawned by another session.\n"
export function isAssignment(message: SessionMessageInfo) {
  return message.type === "user" && message.text.startsWith(assignmentPrefix)
}

function statusOf(message: SessionMessageInfo): TraceStatus {
  if ("error" in message && message.error) return "error"
  if (message.type === "assistant") return message.time.completed === undefined ? "running" : "completed"
  if (message.type === "idle")
    return message.outcome === "succeeded" ? "completed" : message.outcome === "failed" ? "error" : "interrupted"
  if (message.type === "compaction") return message.status === "failed" ? "error" : message.status
  if (message.type === "shell")
    return message.status === "exited"
      ? message.exit === 0
        ? "completed"
        : "error"
      : message.status === "running"
        ? "running"
        : "interrupted"
  return "recorded"
}

type ErrorMessage = (error: SessionError.Error) => string
const originalErrorMessage: ErrorMessage = (error) => error.message

function summaryOf(message: SessionMessageInfo, errorMessage: ErrorMessage) {
  switch (message.type) {
    case "assistant": {
      const first = message.content.find((part) => part.type === "text" && part.text.trim())
      return first?.type === "text" ? firstLine(first.text) : message.error ? errorMessage(message.error) : message.model.id
    }
    case "user":
      return (
        firstLine(isAssignment(message) ? message.text.slice(assignmentPrefix.length) : message.text) ||
        message.files?.[0]?.name ||
        ""
      )
    case "system":
    case "synthetic":
      return message.description || firstLine(message.text)
    case "shell":
      return firstLine(message.command)
    case "agent-switched":
      return message.agent
    case "model-switched":
      return message.model.id
    case "location-switched":
      return message.location.directory
    case "skill":
      return message.name
    case "compaction":
      return "summary" in message ? firstLine(message.summary) : errorMessage(message.error)
    case "idle":
      return message.error ? errorMessage(message.error) : ""
  }
}

export function sessionEvents(
  sessionID: string,
  messages: readonly SessionMessageInfo[],
  errorMessage = originalErrorMessage,
): TraceEvent[] {
  const events: TraceEvent[] = []
  // Older transcripts can lack idle boundaries. Number their actual inputs rather than
  // presenting an inferred execution turn as a recorded one.
  const inputGroup = !messages.some((m) => m.type === "idle") && messages.filter((m) => m.type === "user").length > 1
  let turn = inputGroup ? 0 : 1
  let turnStart = 0
  for (const message of messages) {
    if (inputGroup && message.type === "user") turn++
    const key = sessionID + "/" + message.id
    const end = "completed" in message.time ? message.time.completed : undefined
    events.push({
      key,
      sessionID,
      turn,
      inputGroup,
      message,
      kind: message.type,
      summary: summaryOf(message, errorMessage),
      status: statusOf(message),
      lane:
        message.type === "assistant" || message.type === "idle"
          ? "model"
          : message.type === "shell"
            ? "tools"
            : "input",
      start: message.time.created,
      end,
    })
    if (message.type === "assistant") {
      for (const call of message.content) {
        if (call.type !== "tool") continue
        const input = call.state.input
        const hint =
          typeof input === "string"
            ? input
            : [input.description, input.filePath, input.path, input.command, input.query].find(
                (value): value is string => typeof value === "string",
              )
        events.push({
          key: key + "/" + call.id,
          sessionID,
          turn,
          inputGroup,
          message,
          call,
          kind: call.name === "subagent" || call.name === "task" ? "dispatch" : "tool",
          lane: "tools",
          start: call.time.created,
          end: call.time.completed,
          status: call.state.status,
          summary: hint ? call.name + " · " + firstLine(hint) : call.name,
        })
      }
    }
    if (message.type === "idle") {
      for (let i = turnStart; i < events.length; i++) {
        const event = events[i]
        if (event.status === "running" || event.status === "streaming")
          event.status = message.outcome === "interrupted" ? "interrupted" : "unclosed"
      }
      turnStart = events.length
      turn++
    }
  }
  return events
}

export function eventFields(event: TraceEvent, errorMessage = originalErrorMessage) {
  const fields: {
    label: "payload" | "result" | "error" | "message" | "reasoning" | "files" | "metadata"
    value: string
  }[] = []
  const add = (label: (typeof fields)[number]["label"], value: unknown) => {
    if (value !== undefined && value !== "")
      fields.push({ label, value: typeof value === "string" ? value : JSON.stringify(value, null, 2) })
  }
  const addError = (error: SessionError.Error | undefined) => {
    if (error) add("error", { ...error, message: errorMessage(error) })
  }
  const message = event.message
  if (event.call) {
    const state = event.call.state
    add("payload", state.input)
    if (state.status === "error") add("error", state.error)
    if ("content" in state) {
      for (const part of state.content ?? []) {
        if (part.type === "text") {
          add("result", part.text)
        } else add("files", [part.name, part.mime].filter(Boolean).join(" · "))
      }
    }
  } else if (message.type === "assistant") {
    for (const part of message.content) {
      if (part.type === "text") add("message", part.text)
      if (part.type === "reasoning") add("reasoning", part.text)
    }
    addError(message.error ?? message.retry?.error)
    add("metadata", { agent: message.agent, model: message.model, finish: message.finish, tokens: message.tokens })
  } else if (message.type === "shell") {
    add("payload", message.command)
    add("result", message.output?.output)
    add("metadata", { exit: message.exit, truncated: message.output?.truncated })
  } else if ("text" in message) {
    add("message", message.text)
    if (message.type === "user")
      for (const file of message.files ?? []) add("files", [file.name, file.mime].filter(Boolean).join(" · "))
  } else if (message.type === "compaction") {
    if ("summary" in message) add("message", message.summary)
    if ("error" in message) addError(message.error)
  } else {
    if ("error" in message) addError(message.error)
    if (event.summary) add("message", event.summary)
  }
  return fields
}

// Each column represents consecutive events. The compact map stays bounded for long histories.
export function eventColumns(events: readonly TraceEvent[], limit: number, scale: "sequence" | "time" = "sequence") {
  const width = Math.min(events.length, Math.max(1, limit))
  const count = scale === "time" && events.length ? Math.max(1, limit) : width
  const columns = Array.from({ length: count }, () => ({
    input: [] as string[],
    model: [] as string[],
    tools: [] as string[],
  }))
  const first = events[0]?.start ?? 0
  const last = events.reduce((latest, e) => Math.max(latest, e.end ?? e.start), first)
  const position = (t: number) => Math.min(count - 1, Math.floor(((t - first) * count) / Math.max(1, last - first)))
  events.forEach((event, index) => {
    if (scale === "sequence") {
      columns[Math.floor((index * count) / events.length)][event.lane].push(event.key)
      return
    }
    const from = position(event.start)
    // An open call has a known start, but no measured duration yet.
    const to = Math.max(from, position(event.end ?? event.start))
    for (let i = from; i <= to; i++) columns[i][event.lane].push(event.key)
  })
  return columns
}

export function laneSegments(columns: ReturnType<typeof eventColumns>, lane: Lane) {
  const segments: { start: number; span: number; keys: string[] }[] = []
  columns.forEach((column, index) => {
    const keys = column[lane]
    if (!keys.length) return
    const last = segments.at(-1)
    if (
      last &&
      last.start + last.span === index &&
      last.keys.length === keys.length &&
      keys.every((k, i) => last.keys[i] === k)
    ) {
      last.span++
    } else segments.push({ start: index, span: 1, keys })
  })
  return segments
}

// An empty anchor follows the tail. A reader inspecting history stays on the same first event
// when an earlier page arrives or another executor inserts events before it.
export function windowStart(rows: readonly TraceEvent[], anchor: string, size: number) {
  const index = anchor ? rows.findIndex((e) => e.key === anchor) : -1
  return index < 0 ? Math.max(0, rows.length - size) : index
}
