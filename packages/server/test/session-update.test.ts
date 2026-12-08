import { expect } from "bun:test"
import path from "node:path"
import { mkdir, rename } from "node:fs/promises"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Job } from "@opencode/core/job"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { Shell } from "@opencode/core/shell"
import { Shell as ShellSchema } from "@opencode/schema/shell"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Context, Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SessionsResponse = Schema.Struct({ data: Schema.Array(Schema.toEncoded(Session.Info)) })

const makeServer = Effect.fn(function* (boot?: Parameters<typeof ServerFetch.make>[1], configFile?: string) {
  const { handler, context } = yield* ServerFetch.makeWithContext(
    {
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { file: configFile },
      fs: { filewatcher: false },
      models: { fetch: false },
    },
    boot,
  )
  const request = (
    path: string,
    method: string,
    body?: unknown,
    status = method === "PATCH" || path.endsWith("/model") ? 204 : 200,
  ) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://opencode.local${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      expect(response.status).toBe(status)
      return response.status === 204 ? undefined : response.json()
    })
  return { request, context }
})

it.live("rejects new work for missing project directories while retaining session history", () =>
  Effect.gen(function* () {
    const { request } = yield* makeServer()
    const { path: root } = yield* tmpdirScoped()
    const directory = path.join(root, "project")
    const moved = path.join(root, "moved")
    const create = (status: number) => request("/api/session", "POST", { location: { directory } }, status)
    yield* create(400)
    yield* Effect.promise(() => mkdir(directory))
    const { data } = Schema.decodeUnknownSync(SessionResponse)(yield* create(200))
    yield* Effect.promise(() => rename(directory, moved))
    const base = `/api/session/${data.id}`
    yield* request(`${base}/prompt`, "POST", { text: "Test", resume: false }, 404)
    yield* request(`${base}/message`, "GET")
    yield* Effect.promise(() => rename(moved, directory))
    yield* request(`${base}/prompt`, "POST", { text: "Test", resume: false })
  }).pipe(Effect.scoped),
)

it.live("projects following and fixed executor models through session configuration changes", () =>
  Effect.gen(function* () {
    const { request } = yield* makeServer()
    const model = { providerID: "test", id: "primary", variant: "high" }
    const fixed = { providerID: "test", id: "executor", variant: "default" }
    const next = { providerID: "test", id: "next", variant: "low" }
    const create = (body: unknown) =>
      request("/api/session", "POST", body).pipe(
        Effect.map((response) => Schema.decodeUnknownSync(SessionResponse)(response).data),
      )
    const get = (id: string) =>
      request(`/api/session/${id}`, "GET").pipe(
        Effect.map((response) => Schema.decodeUnknownSync(SessionResponse)(response).data),
      )
    const parent = yield* create({ model, concorde: { access: "workspace" } })
    const first = yield* create({ parentID: parent.id })
    expect(first.model).toEqual(model)
    expect(first.concorde?.workerModel).toBeUndefined()

    yield* request(`/api/session/${parent.id}/model`, "POST", { model: next })
    expect((yield* get(first.id)).model).toEqual(next)
    expect((yield* create({ parentID: parent.id })).model).toEqual(next)

    yield* request(`/api/session/${parent.id}`, "PATCH", { concorde: { access: "full", workerModel: fixed } })
    yield* request(`/api/session/${parent.id}/model`, "POST", { model })
    expect((yield* get(first.id)).model).toEqual(fixed)
    expect((yield* get(parent.id)).concorde).toEqual({ access: "full", workerModel: fixed })

    yield* request(`/api/session/${parent.id}`, "PATCH", { concorde: { access: "full" } })
    const following = yield* get(first.id)
    expect(following.model).toEqual(model)
    expect(following.concorde?.workerModel).toBeUndefined()
    expect(following.concorde?.access).toBe("full")
  }).pipe(Effect.scoped),
)

it.live("uses the primary session's current executor model for actual requests", () =>
  Effect.gen(function* () {
    const requestBody = Schema.Struct({ model: Schema.String, reasoning_effort: Schema.optional(Schema.String) })
    const requests: { sessionID: string | null; body: typeof requestBody.Type }[] = []
    const provider = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            requests.push({
              sessionID: request.headers.get("x-opencode-session-id"),
              body: Schema.decodeUnknownSync(requestBody)(await request.json()),
            })
            return new Response(
              'data: {"id":"reply","choices":[{"index":0,"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
              { headers: { "content-type": "text/event-stream" } },
            )
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const { path: directory } = yield* tmpdirScoped()
    const configFile = path.join(directory, "opencode.json")
    yield* Effect.promise(() =>
      Bun.write(
        configFile,
        JSON.stringify({
          providers: {
            local: {
              package: "@opencode/ai/providers/openai-compatible",
              settings: { baseURL: provider.url.toString(), apiKey: false },
              models: {
                primary: {},
                executor: { variants: [{ id: "high", body: { reasoning_effort: "high" } }] },
                stale: {},
              },
            },
          },
        }),
      ),
    )
    const { request, context } = yield* makeServer(undefined, configFile)
    const bus = Context.get(context, Bus.Service)
    const decode = Schema.decodeUnknownSync(Schema.Struct({ data: Session.Info }))
    const decodeModel = Schema.decodeUnknownSync(Model.Ref)
    const model = { providerID: "local", id: "primary" }
    const workerModel = decodeModel({ providerID: "local", id: "executor", variant: "high" })
    const parent = decode(
      yield* request("/api/session", "POST", {
        location: { directory },
        model,
        concorde: { access: "workspace", workerModel },
      }),
    ).data
    const first = decode(yield* request("/api/session", "POST", { parentID: parent.id, agent: "general" })).data
    const second = decode(yield* request("/api/session", "POST", { parentID: parent.id, agent: "general" })).data
    const stale = decodeModel({ providerID: "local", id: "stale" })
    const override = (sessionID: Session.ID) => bus.publish(SessionEvent.ModelSelected, { sessionID, model: stale })
    const run = (sessionID: Session.ID) =>
      request(`/api/session/${sessionID}/prompt`, "POST", { text: "Run the task" }).pipe(
        Effect.andThen(request(`/api/experimental/session/${sessionID}/wait`, "POST", undefined, 204)),
      )

    yield* request(`/api/session/${first.id}/model`, "POST", { model: stale })
    expect(decode(yield* request(`/api/session/${first.id}`, "GET")).data.model).toEqual(workerModel)
    // Reproduce a stored override from before switchModel stopped accepting child changes.
    yield* override(first.id)
    yield* run(first.id)
    yield* run(second.id)
    const childRequests = (sessionID: Session.ID) =>
      requests.filter((request) => request.sessionID === sessionID).map((request) => request.body)
    expect(childRequests(first.id)).toEqual([{ model: "executor", reasoning_effort: "high" }])
    expect(childRequests(second.id)).toEqual([{ model: "executor", reasoning_effort: "high" }])

    yield* request(`/api/experimental/session/${parent.id}/wait`, "POST", undefined, 204)
    yield* request(`/api/session/${parent.id}`, "PATCH", { concorde: { access: "workspace" } })
    yield* override(first.id)
    yield* run(first.id)
    expect(childRequests(first.id)).toEqual([{ model: "executor", reasoning_effort: "high" }, { model: "primary" }])
  }).pipe(Effect.scoped),
)

it.live("blocks mode changes while a directly submitted executor shell is running", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<string | undefined>()
    const finish = yield* Deferred.make<void>()
    const { request } = yield* makeServer({
      overrides: [Shell.node.replace(Layer.mock(Shell.Service, {
        handoffPrepared: () => false,
        create: (input) => Deferred.succeed(started, input.workspaceRoot).pipe(Effect.as({
          id: ShellSchema.ID.create(),
          status: "running" as const,
          command: input.command,
          cwd: input.cwd ?? process.cwd(),
          shell: "test-shell",
          file: "unused",
          metadata: input.metadata ?? {},
          time: { started: 0 },
        })),
        result: (info) => Deferred.await(finish).pipe(Effect.as({
          info: { ...info, status: "exited" as const, exit: 0 },
          capture: { output: "", truncated: false },
        })),
        output: () => Effect.succeed({ output: "", cursor: 0, size: 0, truncated: false }),
      }))],
    })
    const decode = Schema.decodeUnknownSync(SessionResponse)
    const { path: directory } = yield* tmpdirScoped()
    const create = (body: Record<string, unknown>) => request("/api/session", "POST", { location: { directory }, ...body })
    const primary = decode(yield* create({ concorde: { access: "workspace" } })).data
    const child = decode(yield* create({ parentID: primary.id })).data
    const other = decode(yield* create({ concorde: { access: "workspace" } })).data
    const running = yield* request(`/api/session/${child.id}/shell`, "POST", { command: "echo test" }, 204)
      .pipe(Effect.forkChild)
    yield* Effect.gen(function* () {
      expect(yield* Deferred.await(started)).toBe(primary.location.directory)
      const mode = { concorde: { access: "full" } }
      expect(yield* request(`/api/session/${primary.id}`, "PATCH", mode, 409)).toMatchObject({
        _tag: "SessionBusyError",
        sessionID: primary.id,
      })
      yield* request(`/api/session/${other.id}`, "PATCH", mode)
    }).pipe(Effect.ensuring(Deferred.succeed(finish, undefined)))
    yield* Fiber.join(running)
    yield* request(`/api/session/${primary.id}`, "PATCH", { concorde: { access: "full" } })
  }).pipe(Effect.scoped),
)

it.live("serializes session configuration with executor and background job admission", () =>
  Effect.gen(function* () {
    const checked = yield* Deferred.make<void>()
    const save = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<string>()
    const captured = yield* Deferred.make<SessionExecution.Interface>()
    const jobNode = makeGlobalNode({
      service: Job.Service,
      layer: Layer.effect(
        Job.Service,
        Job.make.pipe(
          Effect.map((jobs) => ({
            ...jobs,
            runningRecoverable: jobs.runningRecoverable.pipe(
              Effect.tap(() => Deferred.succeed(checked, undefined)),
              Effect.tap(() => Deferred.await(save)),
            ),
          })),
        ),
      ),
      deps: [Database.node, Bus.node],
    })
    const executionNode = SessionExecution.node.mapLayer((layer) =>
      layer.pipe(Layer.tap((context) => Deferred.succeed(captured, Context.get(context, SessionExecution.Service)))),
    )
    const { request, context } = yield* makeServer({
      overrides: [Job.node.replace(jobNode), SessionExecution.node.replace(executionNode)],
    })
    const jobs = Context.get(context, Job.Service)
    const execution = yield* Deferred.await(captured)
    const decode = Schema.decodeUnknownSync(Schema.Struct({ data: Session.Info }))
    const root = decode(yield* request("/api/session", "POST", { concorde: { access: "workspace" } })).data
    const child = decode(yield* request("/api/session", "POST", { parentID: root.id })).data
    const path = `/api/session/${root.id}`

    const patch = yield* request(path, "PATCH", { concorde: { access: "full" } }).pipe(Effect.forkChild)
    yield* Deferred.await(checked)
    const wake = yield* execution.wake(child.id).pipe(Effect.forkChild({ startImmediately: true }))
    const start = yield* jobs
      .start({
        id: "executor-shell",
        type: "shell",
        background: true,
        recovery: { kind: "shell", sessionID: child.id, shellID: "executor-shell", command: "true" },
        run: Deferred.await(finish),
      })
      .pipe(Effect.forkChild({ startImmediately: true }))
    const activeBeforeSave = yield* execution.isActive(child.id)
    const jobBeforeSave = yield* jobs.get("executor-shell")
    yield* Deferred.succeed(save, undefined)
    yield* Fiber.join(patch)
    yield* Fiber.join(wake)
    const job = yield* Fiber.join(start)
    expect(activeBeforeSave).toBe(false)
    expect(jobBeforeSave).toBeUndefined()
    yield* execution.awaitIdle(child.id)

    const conflict = yield* request(path, "PATCH", { concorde: { access: "workspace" } }, 409)
    expect(conflict).toMatchObject({ _tag: "SessionBusyError", sessionID: root.id })
    expect(decode(yield* request(`/api/session/${child.id}`, "GET")).data.concorde?.access).toBe("full")
    yield* Deferred.succeed(finish, "")
    yield* jobs.wait({ id: job.id })
    yield* request(path, "PATCH", { concorde: { access: "workspace" } })
    expect(decode(yield* request(`/api/session/${child.id}`, "GET")).data.concorde?.access).toBe("workspace")
  }).pipe(Effect.scoped),
)

it.live("updates session metadata through PATCH", () =>
  Effect.gen(function* () {
    const { request } = yield* makeServer()
    const created = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("/api/session", "POST", { metadata: { source: "create", stale: true } }),
    )
    yield* request(`/api/session/${created.data.id}`, "PATCH", { metadata: { source: "patch" } })
    const updated = Schema.decodeUnknownSync(SessionResponse)(yield* request(`/api/session/${created.data.id}`, "GET"))

    expect(updated.data.metadata).toEqual({ source: "patch" })
  }).pipe(Effect.scoped),
)

it.live("archives and unarchives a session through PATCH", () =>
  Effect.gen(function* () {
    const { request } = yield* makeServer()
    const created = Schema.decodeUnknownSync(SessionResponse)(yield* request("/api/session", "POST", {}))
    const get = () =>
      request(`/api/session/${created.data.id}`, "GET").pipe(
        Effect.map((body) => Schema.decodeUnknownSync(SessionResponse)(body).data),
      )
    const listed = (archived: boolean) =>
      request(`/api/session?archived=${archived}`, "GET").pipe(
        Effect.map((body) => Schema.decodeUnknownSync(SessionsResponse)(body).data.map((item) => item.id)),
      )

    yield* request(`/api/session/${created.data.id}`, "PATCH", { archived: true })
    expect((yield* get()).time.archived).toBeNumber()
    expect(yield* listed(true)).toContain(created.data.id)
    expect(yield* listed(false)).not.toContain(created.data.id)

    yield* request(`/api/session/${created.data.id}`, "PATCH", { archived: false })
    expect((yield* get()).time.archived).toBeUndefined()
    expect(yield* listed(false)).toContain(created.data.id)
  }).pipe(Effect.scoped),
)
