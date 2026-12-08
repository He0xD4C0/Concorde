import { describe, expect } from "bun:test"
import { $ } from "bun"
import fs from "fs/promises"
import path from "path"
import { Effect, Stream } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Project } from "@opencode/core/project"
import { ProjectSchema } from "@opencode/core/project/schema"
import { canonicalProjectID, ProjectTable } from "@opencode/core/project/sql"
import { PermissionTable } from "@opencode/core/permission/sql"
import { PermissionSaved } from "@opencode/schema/permission-saved"
import { SessionTable } from "@opencode/core/session/sql"
import { Session } from "@opencode/schema/session"
import { WorktreeTable } from "@opencode/core/worktree/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Hash } from "@opencode/util/hash"
import { initGit } from "./fixture/git"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Project.node, Database.node, Bus.node])))

describe("Project.list", () => {
  it.effect("returns complete projects ordered by recent activity", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values([
          {
            id: Project.ID.make("older"),
            worktree: abs("/older"),
            vcs: "git",
            name: "Older",
            icon_color: "#000000",
            commands: { start: "bun dev" },
            sandboxes: [abs("/older/sandbox")],
            time_created: 1,
            time_updated: 1,
            time_active: 4,
          },
          {
            id: Project.ID.make("newer"),
            worktree: abs("/newer"),
            sandboxes: [],
            time_created: 2,
            time_updated: 2,
            time_initialized: 3,
            time_active: 3,
          },
        ])
        .run()

      expect(yield* project.list()).toEqual([
        {
          id: Project.ID.make("older"),
          canonical: abs("/older"),
          vcs: "git",
          name: "Older",
          icon: { color: "#000000" },
          commands: { start: "bun dev" },
          time: { created: 1, updated: 1, active: 4 },
          sandboxes: [abs("/older/sandbox")],
        },
        {
          id: Project.ID.make("newer"),
          canonical: abs("/newer"),
          time: { created: 2, updated: 2, active: 3 },
          sandboxes: [],
        },
      ])
    }),
  )
})

describe("Project.update", () => {
  it.effect("updates and clears project metadata", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("update")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/update"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()

      expect(
        yield* project.update({
          projectID: id,
          name: "Updated",
          icon: { color: "blue", override: "data:image/png;base64,test" },
          commands: { start: "bun install" },
        }),
      ).toMatchObject({
        id,
        name: "Updated",
        icon: { color: "blue", override: "data:image/png;base64,test" },
        commands: { start: "bun install" },
      })

      expect(
        yield* project.update({
          projectID: id,
          name: "",
          icon: { color: "", override: "" },
          commands: { start: "" },
        }),
      ).toMatchObject({ id })
      expect((yield* project.list())[0]).toEqual({
        id,
        canonical: abs("/update"),
        time: { created: 1, updated: expect.any(Number), active: 1 },
        sandboxes: [],
      })
    }),
  )
})

describe("Project.activate", () => {
  it.effect("records activity without editing metadata time and throttles repeats", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("activate")
      yield* db
        .insert(ProjectTable)
        .values({ id, worktree: abs("/activate"), sandboxes: [], time_created: 1, time_updated: 1, time_active: 1 })
        .run()

      yield* project.activate(id)
      const first = (yield* project.list())[0]
      expect(first?.time.updated).toBe(1)
      expect(first?.time.active).toBeGreaterThan(1)

      yield* db.update(ProjectTable).set({ time_active: 2, time_updated: 1 }).run()
      yield* project.activate(id)
      expect((yield* project.list())[0]?.time).toEqual({ created: 1, updated: 1, active: 2 })
    }),
  )
})

describe("Project archiving", () => {
  it.effect("lists archived projects only when requested", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values([
          { id: Project.ID.make("active"), worktree: abs("/active"), sandboxes: [], time_active: 2 },
          {
            id: Project.ID.make("archived"),
            worktree: abs("/archived"),
            sandboxes: [],
            time_active: 1,
            time_archived: 5,
          },
        ])
        .run()

      expect((yield* project.list()).map((item) => item.id)).toEqual([Project.ID.make("active")])
      const all = yield* project.list({ archived: true })
      expect(all.map((item) => item.id)).toEqual([Project.ID.make("active"), Project.ID.make("archived")])
      expect(all[1]?.time.archived).toBe(5)
    }),
  )

  it.live("archives projects whose directories are gone and unarchives them on resolve", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const kept = path.join(tmp.path, "kept")
      const removed = path.join(tmp.path, "removed")
      yield* Effect.promise(() => Promise.all([fs.mkdir(kept), fs.mkdir(removed)]))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const keptProject = yield* project.resolve(abs(kept))
      const removedProject = yield* project.resolve(abs(removed))
      yield* project.update({ projectID: removedProject.id, name: "Removed" })
      yield* idle()
      const updated = (yield* project.list()).find((item) => item.id === removedProject.id)?.time.updated
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* Effect.promise(() => fs.rm(removed, { recursive: true }))
      yield* project.sweep()
      yield* project.sweep()
      yield* Effect.yieldNow

      expect((yield* project.list()).map((item) => item.id)).toEqual([keptProject.id])
      const archived = (yield* project.list({ archived: true })).find((item) => item.id === removedProject.id)
      expect(archived?.time.archived).toBeNumber()
      expect(archived?.time.updated).toBe(updated)
      expect(updates).toEqual([archived!])

      yield* Effect.promise(() => fs.mkdir(removed))
      yield* project.resolve(abs(removed))
      yield* project.resolve(abs(removed))
      yield* Effect.yieldNow

      const restored = (yield* project.list()).find((item) => item.id === removedProject.id)
      expect(restored).toMatchObject({ name: "Removed", time: { updated } })
      expect(restored?.time.archived).toBeUndefined()
      expect(updates).toEqual([archived!, restored!])
    }),
  )

  it.live("archives a missing checkout independently of surviving clones", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const main = path.join(tmp.path, "repo")
      const clone = path.join(tmp.path, "clone")
      const linked = path.join(tmp.path, "linked")
      yield* Effect.promise(async () => {
        await fs.mkdir(main)
        await initRepo(main, { commit: true, remote: "git@github.com:owner/repo.git" })
        await $`git clone --no-hardlinks ${main} ${clone}`.quiet()
        await $`git remote set-url origin git@github.com:owner/repo.git`.cwd(clone).quiet()
        await $`git worktree add ${linked} -b linked`.cwd(main).quiet()
      })
      const project = yield* Project.Service
      const initial = yield* project.resolve(abs(main))
      yield* project.resolve(abs(linked))
      yield* project.resolve(abs(clone))
      yield* idle()

      yield* Effect.promise(() => fs.rm(main, { recursive: true }))
      yield* project.sweep()

      const all = yield* project.list({ archived: true })
      expect(all.find(item => item.id === initial.id)?.time.archived).toBeDefined()
      expect((yield* project.resolve(abs(clone))).id).not.toBe(initial.id)
    }),
  )

  it.live("skips projects updated or active within the last sweep interval", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const old = Date.now() - 2 * 60 * 60 * 1000
      yield* db
        .insert(ProjectTable)
        .values([
          {
            id: Project.ID.make("updated"),
            worktree: abs("/opencode-missing-updated"),
            sandboxes: [],
            time_active: old,
          },
          {
            id: Project.ID.make("active"),
            worktree: abs("/opencode-missing-active"),
            sandboxes: [],
            time_updated: old,
          },
          {
            id: Project.ID.make("idle"),
            worktree: abs("/opencode-missing-idle"),
            sandboxes: [],
            time_updated: old,
            time_active: old,
          },
        ])
        .run()

      yield* project.sweep()

      expect((yield* project.list()).map((item) => item.id).toSorted()).toEqual([
        Project.ID.make("active"),
        Project.ID.make("updated"),
      ])
    }),
  )

  it.effect("never archives the global project", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values({
          id: Project.ID.global,
          worktree: abs("/opencode-missing-global"),
          sandboxes: [],
          time_updated: 1,
          time_active: 1,
        })
        .run()

      yield* project.sweep()

      expect((yield* project.list()).map((item) => item.id)).toEqual([Project.ID.global])
    }),
  )
})

// Backdates every Project past the sweep's recent-activity window.
const idle = Effect.fn(function* () {
  const db = (yield* Database.Service).db
  yield* db.update(ProjectTable).set({ time_updated: 1, time_active: 1 }).run()
})

function abs(value: string) {
  return AbsolutePath.make(value)
}

function real(value: string) {
  return Effect.promise(() => fs.realpath(value)).pipe(Effect.map((value) => AbsolutePath.make(value)))
}

async function initRepo(dir: string, opts?: { commit?: boolean; remote?: string }) {
  await initGit(dir)
  if (opts?.commit) await $`git commit --allow-empty -m root`.cwd(dir).quiet()
  if (opts?.remote) await $`git remote add origin ${opts.remote}`.cwd(dir).quiet()
}

describe("Project.resolve", () => {
  if (process.platform === "win32") it.live("merges proven duplicate directory projects without widening grants", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = abs(path.join(tmp.path, "MergedProject"))
      yield* Effect.promise(() => fs.mkdir(directory))
      const [left, right] = [abs(directory.toLowerCase()), abs(directory.toUpperCase())]
      const ids = [left, right].map((spelling) => Project.ID.make(Hash.fast(`directory:${spelling}`)))
      const { db } = yield* Database.Service
      yield* db.insert(ProjectTable).values([left, right].map((worktree, index) => ({
        id: ids[index]!,
        worktree,
        sandboxes: [],
        commands: { start: String(index) },
      }))).run()
      for (const id of ids) yield* db.insert(PermissionTable).values(["shared", id].map((resource) => ({
        id: PermissionSaved.ID.create(),
        project_id: id,
        action: "read",
        resource,
      }))).run()
      const checkout = abs(path.join(directory, "checkout"))
      yield* db.insert(WorktreeTable).values({ project_id: ids[1]!, directory: checkout }).run()
      const sessionID = Session.ID.create()
      yield* db.insert(SessionTable).values({
        id: sessionID,
        project_id: ids[1]!,
        slug: "merge-test",
        directory,
        version: "test",
      }).run()
      const projects = yield* Project.Service
      const resolved = yield* projects.resolve(directory)
      const old = ids.find((id) => id !== resolved.id)!
      expect(yield* canonicalProjectID(db, old)).toBe(resolved.id)
      expect(yield* projects.update({ projectID: old, name: "Renamed" })).toMatchObject({ id: resolved.id, name: "Renamed" })
      expect((yield* projects.list()).find((item) => item.id === resolved.id)?.commands).toBeUndefined()
      expect(yield* db.select().from(PermissionTable).all()).toMatchObject([{ project_id: resolved.id, resource: "shared" }])
      expect(yield* db.select().from(WorktreeTable).all()).toMatchObject([{ project_id: resolved.id, directory: checkout }])
      expect(yield* db.select().from(SessionTable).all()).toMatchObject([{ id: sessionID, project_id: resolved.id }])
    }),
  )
  if (process.platform === "win32") it.live("preserves an existing directory project ID across path spellings", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = abs(path.join(tmp.path, "MixedCaseProject"))
      yield* Effect.promise(() => fs.mkdir(directory))
      const legacy = abs(directory.toUpperCase())
      const id = Project.ID.make(Hash.fast(`directory:${legacy}`))
      const { db } = yield* Database.Service
      yield* db.insert(ProjectTable).values({ id, worktree: legacy, sandboxes: [] }).run()
      const projects = yield* Project.Service
      expect((yield* projects.resolve(directory)).id).toBe(id)
      expect((yield* projects.resolve(abs(directory.toLowerCase()))).id).toBe(id)
      expect((yield* projects.list()).filter((project) => project.id !== Project.ID.global).map((project) => project.id))
        .toEqual([id])
    }),
  )
  it.live("creates distinct deterministic projects for exact markerless directories", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = yield* Project.Service
      const nested = path.join(tmp.path, "notes", "drafts")
      yield* Effect.promise(() => fs.mkdir(nested, { recursive: true }))

      const result = yield* project.resolve(abs(tmp.path))
      const repeated = yield* project.resolve(abs(`${tmp.path}${path.sep}.`))
      const child = yield* project.resolve(abs(nested))

      expect(result.id).not.toBe(Project.ID.global)
      expect(repeated.id).toBe(result.id)
      expect(child.id).not.toBe(result.id)
      expect(result.directory).toBe(yield* real(tmp.path))
      expect(child.directory).toBe(yield* real(nested))
      expect(result.canonical).toBe(result.directory)
      expect(result.previous).toBeUndefined()
      expect(result.vcs).toBeUndefined()
    }),
  )

  it.live("adding Git metadata preserves the selected folder identity", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "packages", "app")
      yield* Effect.promise(() => fs.mkdir(nested, { recursive: true }))
      const project = yield* Project.Service
      const root = yield* project.resolve(abs(tmp.path))
      const child = yield* project.resolve(abs(nested))

      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      const repository = yield* project.resolve(abs(nested))

      expect(root.id).not.toBe(child.id)
      expect(repository.id).not.toBe(root.id)
      expect(repository.id).toBe(child.id)
      expect(repository.directory).toBe(yield* real(nested))
      expect(repository.vcs?.type).toBe("git")
    }),
  )

  it.live("does not publish project updates for first or repeated resolutions", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* project.resolve(abs(tmp.path))
      yield* project.resolve(abs(tmp.path))
      yield* Effect.yieldNow

      expect(updates).toEqual([])
    }),
  )

  it.live("returns deterministic directory project for git repo with no commits and no remote", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const first = path.join(tmp.path, "first")
      const second = path.join(tmp.path, "second")
      yield* Effect.promise(async () => {
        await Promise.all([fs.mkdir(first), fs.mkdir(second)])
        await Promise.all([initRepo(first), initRepo(second)])
      })
      const db = (yield* Database.Service).db
      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: abs("/"), sandboxes: [] })
        .onConflictDoNothing()
        .run()
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(first))
      const other = yield* project.resolve(abs(second))
      const expected = yield* real(first)

      expect(result.id).toBe(Project.ID.make(Hash.fast(`directory:${expected}`)))
      expect(result.id).not.toBe(Project.ID.global)
      expect(other.id).not.toBe(result.id)
      expect(result.directory).toBe(expected)
      expect(result.canonical).toBe(expected)
      expect(result.previous).toBeUndefined()
      expect(result.vcs?.type).toBe("git")
      expect((yield* project.list()).find((item) => item.id === result.id)?.canonical).toBe(expected)
    }),
  )

  it.live("retains selected folder identity across origin, revision and legacy cache changes", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = yield* Project.Service
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "https://example.org/one.git" }))
      const initial = yield* project.resolve(abs(tmp.path))
      yield* Effect.promise(async () => {
        await $`git remote set-url origin https://example.org/two.git`.cwd(tmp.path).quiet()
        await $`git commit --allow-empty -m next`.cwd(tmp.path).quiet()
        await Bun.write(path.join(tmp.path, ".git", "opencode"), "old-id")
      })
      const next = yield* project.resolve(abs(tmp.path))
      expect(next.id).toBe(initial.id)
      expect(next.previous).toBeUndefined()
    }),
  )

  it.live("does not write the cache while resolving", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      const project = yield* Project.Service

      yield* project.resolve(abs(tmp.path))

      expect(yield* Effect.promise(() => Bun.file(path.join(tmp.path, ".git", "opencode")).exists())).toBe(false)
    }),
  )

  it.live("prefers git when both git and mercurial metadata exist", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".hg")))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.vcs?.type).toBe("git")
    }),
  )

  it.live("prefers the nearest mercurial marker over an outer git repository", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "nested")
      yield* Effect.promise(async () => {
        await initRepo(tmp.path, { commit: true })
        await fs.mkdir(path.join(nested, ".hg"), { recursive: true })
        await fs.mkdir(path.join(nested, "app"))
      })
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(path.join(nested, "app")))

      expect(result.vcs?.type).toBe("hg")
      expect(result.directory).toBe(yield* real(path.join(nested, "app")))
    }),
  )

  it.live("prefers the nearest git marker over an outer mercurial repository", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "nested")
      yield* Effect.promise(async () => {
        await fs.mkdir(path.join(tmp.path, ".hg"))
        await fs.mkdir(path.join(nested, "app"), { recursive: true })
        await initRepo(nested, { commit: true })
      })
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(path.join(nested, "app")))

      expect(result.vcs?.type).toBe("git")
      expect(result.directory).toBe(yield* real(path.join(nested, "app")))
    }),
  )

  it.live("returns directory project for unreadable mercurial metadata", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".hg")))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))
      const expected = yield* real(tmp.path)

      expect(result.vcs?.type).toBe("hg")
      expect(result.id).toBe(Project.ID.make(Hash.fast(`directory:${expected}`)))
      expect(result.id).not.toBe(Project.ID.global)
    }),
  )

})
