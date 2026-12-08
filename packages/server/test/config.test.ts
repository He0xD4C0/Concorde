import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Config } from "@opencode/schema/config"
import { ConfigProvider } from "@opencode/schema/config/provider"
import { Effect, Schema } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"
import { AbsolutePath } from "@opencode/schema/schema"

it.live("returns ordered config entries for the requested directory", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-endpoint-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    const config = path.join(project, "opencode.json")
    yield* Effect.promise(() =>
      Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
    )
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        JSON.stringify({
          permissions: [
            { action: "shell", resource: "*", effect: "ask" },
            { action: "shell", resource: "git status", effect: "allow" },
          ],
          mcp: { servers: { docs: { type: "remote", url: "https://example.com/mcp" } } },
        }),
      ),
    )
    const defaultServer = yield* startServer(global)
    const defaultUrl = new URL("/api/config", defaultServer.base)
    defaultUrl.searchParams.set("location[directory]", project)
    const defaults = yield* Effect.promise(() => fetch(defaultUrl, { headers: defaultServer.headers }))
    const defaultEntries = Schema.decodeUnknownSync(Schema.Array(Config.Entry))(
      yield* Effect.promise(() => defaults.json()),
    )
    expect(defaults.status).toBe(200)
    expect(defaultEntries.some((entry) => entry.type === "document" && entry.path === config)).toBe(false)

    const server = yield* startServer(global, { project: true })
    const url = new URL("/api/config", server.base)
    url.searchParams.set("location[directory]", project)
    const response = yield* Effect.promise(() => fetch(url, { headers: server.headers }))
    const body: unknown = yield* Effect.promise(() => response.json())
    const entries = Schema.decodeUnknownSync(Schema.Array(Config.Entry))(body)

    expect(response.status).toBe(200)
    expect(Array.isArray(entries)).toBe(true)
    const document = entries.find(
      (entry): entry is Config.Document => entry.type === "document" && entry.path === config,
    )
    expect(document?.info.permissions).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "shell", resource: "git status", effect: "allow" },
    ])
    expect(document?.path).toBe(AbsolutePath.make(config))
    if (!Array.isArray(body)) throw new Error("Expected a config entry array")
    const raw = body.find((entry) => isRecord(entry) && entry["type"] === "document" && entry["path"] === config)
    if (!isRecord(raw) || !isRecord(raw["info"])) throw new Error("Expected a config document")
    expect(raw["info"]).not.toHaveProperty("default_agent")
    expect(raw["info"]).not.toHaveProperty("model")
    const mcp = raw["info"]["mcp"]
    if (!isRecord(mcp) || !isRecord(mcp["servers"]) || !isRecord(mcp["servers"]["docs"]))
      throw new Error("Expected an MCP server config")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("headers")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("oauth")
  }),
)

it.live("updates the global shell without replacing unrelated JSONC", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-shells-")))
    const global = path.join(tmp.path, "global")
    const config = path.join(global, "opencode.jsonc")
    yield* Effect.promise(() => fs.mkdir(global, { recursive: true }))
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        `{
  // keep this comment
  "model": "provider/model",
  "shell": "bash"
}
`,
      ),
    )
    const server = yield* startServer(global)
    const response = yield* Effect.promise(() =>
      fetch(new URL("/api/experimental/config", server.base), {
        method: "PATCH",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({ shell: "/bin/zsh" }),
      }),
    )

    expect(response.status).toBe(204)
    const text = yield* Effect.promise(() => fs.readFile(config, "utf8"))
    expect(text).toContain("// keep this comment")
    expect(text).toContain('"model": "provider/model"')
    expect(text).toContain('"shell": "/bin/zsh"')

    const shells = yield* Effect.promise(() =>
      fetch(new URL("/api/config/shell", server.base), { headers: server.headers }),
    )
    expect(shells.status).toBe(200)
    expect(Array.isArray(yield* Effect.promise(() => shells.json()))).toBe(true)
  }),
)

it.live("patches MCP grants in the highest-priority global file that defines the server", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-mcp-")))
    const json = path.join(tmp.path, "opencode.json")
    const jsonc = path.join(tmp.path, "opencode.jsonc")
    const serverConfig = { type: "remote", url: "https://example.com/mcp", disabled: true }
    const defaults = '{\n  // higher-priority file without this server\n  "shell": "bash"\n}\n'
    yield* Effect.promise(async () => {
      await Bun.write(json, JSON.stringify({ mcp: { servers: { docs: serverConfig } } }))
      await Bun.write(jsonc, defaults)
    })
    const server = yield* startServer(tmp.path)
    const update = (body: unknown) =>
      Effect.promise(() =>
        fetch(new URL("/api/experimental/config", server.base), {
          method: "PATCH",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
    const patch = { mcpTool: { server: "docs", tool: "read", grant: "primary-read" } }
    const missing = yield* update({ mcpTool: { ...patch.mcpTool, server: "runtime-only" } })
    expect(missing.status).toBe(400)
    expect(yield* Effect.promise(() => missing.json())).toMatchObject({
      message: "Save the MCP server in Core settings before changing its tool permissions.",
    })
    expect((yield* update(patch)).status).toBe(204)
    const lower = yield* Effect.promise(() => Bun.file(json).text())
    expect(JSON.parse(lower).mcp.servers.docs.toolGrants).toEqual({ read: "primary-read" })
    expect(yield* Effect.promise(() => Bun.file(jsonc).text())).toBe(defaults)

    expect((yield* update({ mcpServer: { name: "docs", config: serverConfig }, ...patch })).status).toBe(204)
    const higher = yield* Effect.promise(() => Bun.file(jsonc).text())
    expect(higher).toContain("// higher-priority file without this server")
    expect(higher).toContain('"read": "primary-read"')
    expect((yield* update({ mcpTool: { ...patch.mcpTool, grant: null } })).status).toBe(204)
    expect(yield* Effect.promise(() => Bun.file(jsonc).text())).not.toContain('"read"')
    expect(yield* Effect.promise(() => Bun.file(json).text())).toBe(lower)
  }),
)

it.live("edits a compatible provider in the global file that defines it", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("concorde-config-provider-")))
    const json = AbsolutePath.make(path.join(tmp.path, "opencode.json"))
    const jsonc = AbsolutePath.make(path.join(tmp.path, "opencode.jsonc"))
    const baseURL = "https://api.example.test/v1"
    const provider = {
      package: ConfigProvider.compatiblePackages.chat,
      name: "Original provider",
      settings: { baseURL, apiKey: false },
      models: { "test-model": { name: "Test model" } },
    }
    const lower = JSON.stringify({ providers: { custom: provider, shared: provider } }) + "\n"
    const higher = JSON.stringify({ providers: { shared: { ...provider, name: "Higher priority" } } }) + "\n"
    const projects = [path.join(tmp.path, "workspace-a"), path.join(tmp.path, "workspace-b")]
    yield* Effect.promise(() => Promise.all(projects.map((directory) => fs.mkdir(directory))))
    yield* Effect.promise(() => Promise.all([Bun.write(json, lower), Bun.write(jsonc, higher)]))
    const server = yield* startServer(tmp.path)
    const entriesResponse = yield* Effect.promise(() =>
      fetch(new URL("/api/config", server.base), { headers: server.headers }),
    )
    expect(entriesResponse.status).toBe(200)
    const entries = Schema.decodeUnknownSync(Schema.Array(Config.Entry))(
      yield* Effect.promise(() => entriesResponse.json()),
    )
    expect(entries.flatMap((entry) => (entry.type === "document" && entry.writable ? [entry.path] : []))).toEqual([
      json,
      jsonc,
    ])
    const models = (directory: string) => Effect.promise(async () => {
      const url = new URL("/api/model", server.base)
      url.searchParams.set("location[directory]", directory)
      const result = await fetch(url, { headers: server.headers })
      expect(result.status).toBe(200)
      return (await result.json() as { data: { providerID: string; id: string }[] }).data
    })
    for (const directory of projects) {
      expect((yield* models(directory)).some((model) => model.providerID === "new-provider")).toBe(false)
    }
    const requests: string[] = []
    const providerServer = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          if (new URL(request.url).pathname !== "/chat/completions") return new Response(null, { status: 404 })
          const body = await request.json() as { model: string }
          requests.push(body.model)
          return new Response(
            'data: {"id":"reply","choices":[{"index":0,"delta":{"content":"provider-ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })),
      (provider) => Effect.promise(() => provider.stop(true)),
    )
    const post = (route: string, payload?: unknown) => fetch(new URL(route, server.base), {
      method: "POST",
      headers: { ...server.headers, "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    const sessions = yield* Effect.forEach(projects, (directory) => Effect.promise(async () => {
      const response = await post("/api/session", {
        title: "Provider readiness", location: { directory }, model: { providerID: "new-provider", id: "test-model" },
      })
      expect(response.status).toBe(200)
      return (await response.json() as { data: { id: string } }).data.id
    }))

    const update = (id: string, create = false) =>
      Effect.promise(() =>
        fetch(new URL("/api/experimental/config", server.base), {
          method: "PATCH",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({
            compatibleProvider: {
              id, name: "Updated provider", protocol: "chat",
              baseURL: create ? providerServer.url.href : baseURL, models: ["test-model"], create,
            },
          }),
        }),
      )
    expect((yield* update("custom")).status).toBe(204)
    const edited = yield* Effect.promise(() => Bun.file(json).text())
    expect(JSON.parse(edited).providers).toEqual({ custom: { ...provider, name: "Updated provider" }, shared: provider })
    expect(yield* Effect.promise(() => Bun.file(jsonc).text())).toBe(higher)

    expect((yield* update("shared")).status).toBe(204)
    expect((yield* update("new-provider", true)).status).toBe(204)
    yield* Effect.forEach(sessions, (id) => Effect.promise(async () => {
      expect((await post(`/api/session/${id}/prompt`, { text: "Check provider readiness" })).status).toBe(200)
      expect((await post(`/api/experimental/session/${id}/wait`)).status).toBe(204)
      const history = await fetch(new URL(`/api/session/${id}/message`, server.base), { headers: server.headers })
      expect(await history.text()).toContain("provider-ready")
    }), { concurrency: "unbounded", discard: true })
    expect(requests).toEqual(["test-model", "test-model"])
    const refreshed = yield* Effect.forEach(projects, models, { concurrency: "unbounded" })
    for (const catalog of refreshed) {
      expect(catalog.some((model) => model.providerID === "new-provider" && model.id === "test-model")).toBe(true)
    }
    const primary = yield* Effect.promise(() => Bun.file(jsonc).text())
    expect(JSON.parse(primary).providers.shared).toEqual({ ...provider, name: "Updated provider" })
    expect(JSON.parse(primary).providers["new-provider"].name).toBe("Updated provider")
    expect(yield* Effect.promise(() => Bun.file(json).text())).toBe(edited)
    const concurrent = yield* Effect.all([update("concurrent-a", true), update("concurrent-b", true)], {
      concurrency: "unbounded",
    })
    expect(concurrent.map((response) => response.status)).toEqual([204, 204])
    const final = JSON.parse(yield* Effect.promise(() => Bun.file(jsonc).text()))
    expect(Object.keys(final.providers)).toEqual(expect.arrayContaining(["concurrent-a", "concurrent-b"]))
  }).pipe(Effect.scoped),
  15_000,
)

it.live("refreshes search and MCP for two warm locations before a global PATCH returns", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("concorde-config-refresh-")))
    const global = path.join(tmp.path, "global")
    const projects = ["first", "second"].map((name) => path.join(tmp.path, name))
    yield* Effect.promise(async () => {
      await Promise.all([global, ...projects].map((directory) => fs.mkdir(directory)))
      await Bun.write(path.join(global, "opencode.json"), JSON.stringify({ websearch: false }))
      for (const directory of projects) {
        await Bun.write(path.join(directory, "opencode.json"), JSON.stringify({ websearch: false }))
      }
    })
    const search = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const url = new URL(request.url)
          expect(url.pathname).toBe("/search")
          expect(url.searchParams.get("format")).toBe("json")
          return Response.json({ results: [{ url: "https://example.test/" + url.searchParams.get("q"), title: null, content: null }] })
        },
      })),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const server = yield* startServer(global, { project: true })
    const request = (route: string, method: string, body?: unknown, directory?: string) => {
      const url = new URL(route, server.base)
      if (directory) url.searchParams.set("location[directory]", directory)
      return fetch(url, {
        method,
        headers: { ...server.headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    }
    const catalog = async (route: string, directory: string) => {
      const response = await request(route, "GET", undefined, directory)
      expect(response.status).toBe(200)
      return (await response.json()).data
    }
    yield* Effect.promise(async () => {
      for (const directory of projects) {
        expect(await catalog("/api/websearch/provider", directory)).not.toContainEqual(expect.objectContaining({ id: "searxng" }))
        expect(await catalog("/api/mcp", directory)).toEqual([])
      }
      const patch = await request("/api/experimental/config", "PATCH", {
        websearch: { provider: "searxng", url: search.url.href },
        mcpServer: { name: "docs", config: { type: "remote", url: search.url.href, disabled: true } },
      })
      expect(patch.status).toBe(204)
      for (const directory of projects) {
        const query = path.basename(directory)
        const response = await request("/api/websearch", "POST", { query }, directory)
        expect(response.status).toBe(200)
        expect(await response.text()).toContain("https://example.test/" + query)
        expect(await catalog("/api/mcp", directory)).toContainEqual(expect.objectContaining({ name: "docs" }))
      }
    })
  }),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
