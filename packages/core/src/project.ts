export * as Project from "./project.js"

import { Context, Duration, Effect, Layer, Schedule, Schema, Scope } from "effect"
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm"
import path, { type PlatformPath } from "path"
import { AbsolutePath } from "./schema.js"
import { Bus } from "./bus.js"
import { Database } from "./database/database.js"
import { storedAbsolutePath } from "./database/path.js"
import { EnvironmentHost } from "./environment/host.js"
import { Worktree } from "@opencode/schema/worktree"
import { FSUtil } from "@opencode/util/fs-util"
import { Git } from "./git.js"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Hash } from "@opencode/util/hash"
import { ProjectSchema } from "./project/schema.js"
import { canonicalProjectID, ProjectDirectoryTable, projectAliasKey, ProjectTable, upsertProject } from "./project/sql.js"
import { AutomationTable } from "./automation/sql.js"
import { PermissionTable } from "./permission/sql.js"
import { SessionTable } from "./session/sql.js"
import { KVTable } from "./kv/sql.js"
import { ProjectIcon } from "./project/icon.js"
import { WorktreeTable } from "./worktree/sql.js"

export const ID = ProjectSchema.ID
export type ID = ProjectSchema.ID

export const Vcs = ProjectSchema.Vcs
export type Vcs = ProjectSchema.Vcs

export const Current = ProjectSchema.Current
export type Current = ProjectSchema.Current

export const Info = ProjectSchema.Info
export interface Info extends Schema.Schema.Type<typeof Info> {}

export const UpdateInput = ProjectSchema.UpdateInput
export type UpdateInput = ProjectSchema.UpdateInput

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Project.NotFoundError", {
  projectID: ID,
}) {}

export interface Resolved {
  readonly previous?: ID
  readonly id: ID
  readonly directory: AbsolutePath
  // The selected project folder. Repository roots are carried separately in vcs.
  readonly canonical: AbsolutePath
  readonly vcs?: Vcs
}

// Keep this filesystem-only; permission checks use it and should not execute VCS commands.
export const root = Effect.fn("Project.root")(
  function* (
    fs: { readonly exists: (path: string) => Effect.Effect<boolean, unknown> },
    input: AbsolutePath,
    markers: readonly string[] = [".git", ".hg"],
    rules: Pick<PlatformPath, "dirname" | "join"> = path,
  ) {
    for (let current: string = input; ; current = rules.dirname(current)) {
      for (const marker of markers) {
        if (yield* fs.exists(rules.join(current, marker))) return AbsolutePath.make(current)
      }
      if (rules.dirname(current) === current) return undefined
    }
  },
  Effect.orElseSucceed(() => undefined),
)

export const ACTIVATE_INTERVAL = 60_000
const SWEEP_INTERVAL = Duration.hours(1)

export interface Options {
  readonly now?: () => number
}

const Now = Context.Reference<() => number>("@opencode/Project/Now", { defaultValue: () => Date.now })

export interface ListInput {
  /** Includes archived Projects when true. */
  readonly archived?: boolean
}

export interface ResolveOptions {
  /** Discover ownership without persisting or announcing it. */
  readonly persist?: boolean
  /** Whether the path lives on this host's filesystem. Defaults to true. */
  readonly local?: boolean
}

export interface ActivateOptions {
  /** Forks unthrottled persistence writes into `forkIn` instead of blocking the caller. */
  readonly forkIn?: Scope.Scope
}

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<ReadonlyArray<Info>>
  readonly update: (input: UpdateInput) => Effect.Effect<Info, NotFoundError>
  /** Records Project activity for recency ordering, at most once per minute per Project. */
  readonly activate: (projectID: ID, options?: ActivateOptions) => Effect.Effect<void>
  /** Resolves the owning Project, persisting it unless `persist` is false. */
  readonly resolve: (input: AbsolutePath, options?: ResolveOptions) => Effect.Effect<Resolved>
  /** Archives Projects whose known directories are all gone; resolving a Project unarchives it. */
  readonly sweep: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Project") {}

function fromRow(row: typeof ProjectTable.$inferSelect): Info {
  const icon =
    row.icon_url || row.icon_url_override || row.icon_color
      ? {
          url: row.icon_url ?? undefined,
          override: row.icon_url_override ?? undefined,
          color: row.icon_color ?? undefined,
        }
      : undefined
  return {
    id: row.id,
    canonical: row.worktree,
    vcs: row.vcs ?? undefined,
    name: row.name ?? undefined,
    icon,
    commands: row.commands ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      active: row.time_active,
      archived: row.time_archived ?? undefined,
    },
    sandboxes: row.sandboxes,
  }
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const now = yield* Now
    const fs = yield* FSUtil.Service
    const git = yield* Git.Service
    const bus = yield* Bus.Service
    const db = (yield* Database.Service).db
    const scope = yield* Scope.Scope
    const host = yield* EnvironmentHost.Service
    const hostLocal = host.available

    const directoryID = (directory: AbsolutePath) => ID.make(Hash.fast(`directory:${directory}`))
    const mergeDirectories = (directory: AbsolutePath, preferred: ID, candidates: readonly ID[]) =>
      db.transaction((tx) => Effect.gen(function* () {
        const projects = yield* tx.select().from(ProjectTable).where(inArray(ProjectTable.id, candidates)).all()
        const id = yield* canonicalProjectID(tx, preferred)
        const primary = projects.find((row) => row.id === id)
        if (!primary || projects.length < 2) return id
        const duplicates = projects.filter((row) => row.id !== id).map((row) => row.id)
        const ids = [id, ...duplicates]
        const grants = yield* tx.select().from(PermissionTable).where(inArray(PermissionTable.project_id, ids)).all()
        const shared = grants.filter((grant) => grant.project_id === id && ids.every((projectID) =>
          grants.some((row) => row.project_id === projectID && row.action === grant.action && row.resource === grant.resource)))

        for (const duplicate of duplicates) {
          yield* tx.update(KVTable).set({ value: id }).where(and(
            sql`${KVTable.key} LIKE 'project:alias:%'`,
            sql`json_extract(${KVTable.value}, '$') = ${duplicate}`,
          )).run()
          yield* tx.insert(KVTable).values({ key: projectAliasKey(duplicate), value: id }).run()
        }
        yield* tx.insert(KVTable).values({
          key: `project:merge:${id}:${duplicates.join(",")}`,
          value: { projects, grants },
        }).run()
        const retained = new Set(shared.map((grant) => grant.id))
        const revoked = grants.filter((grant) => grant.project_id === id && !retained.has(grant.id)).map((grant) => grant.id)
        if (revoked.length) yield* tx.delete(PermissionTable).where(inArray(PermissionTable.id, revoked)).run()

        const worktrees = yield* tx.select().from(WorktreeTable).where(inArray(WorktreeTable.project_id, duplicates)).all()
        for (const row of worktrees)
          yield* tx.insert(WorktreeTable).values({ ...row, project_id: id }).onConflictDoNothing().run()
        const registered = yield* tx.select().from(ProjectDirectoryTable)
          .where(inArray(ProjectDirectoryTable.project_id, duplicates)).all()
        for (const row of registered)
          yield* tx.insert(ProjectDirectoryTable).values({ ...row, project_id: id }).onConflictDoNothing().run()
        yield* tx.update(SessionTable).set({ project_id: id }).where(inArray(SessionTable.project_id, duplicates)).run()
        yield* tx.update(AutomationTable).set({ project_id: id }).where(inArray(AutomationTable.project_id, duplicates)).run()
        yield* tx.update(ProjectTable).set({
          worktree: directory,
          sandboxes: [...new Set(projects.flatMap((row) => row.sandboxes))],
          commands: projects.every((row) => row.commands?.start === primary.commands?.start) ? primary.commands : null,
        }).where(eq(ProjectTable.id, id)).run()
        yield* tx.delete(ProjectTable).where(inArray(ProjectTable.id, duplicates)).run()
        return id
      })).pipe(Effect.orDie)
    const announcing = new Set<string>()
    const persist = Effect.fnUntraced(function* (project: Resolved, local = true) {
      const previous = local
        ? yield* db
            .select({ canonical: ProjectTable.worktree })
            .from(ProjectTable)
            .where(eq(ProjectTable.id, project.id))
            .get()
            .pipe(Effect.orDie)
        : undefined
      yield* upsertProject(db, project).pipe(Effect.orDie)
      const unarchived = yield* db
        .update(ProjectTable)
        .set({ time_archived: null, time_updated: sql`${ProjectTable.time_updated}` })
        .where(and(eq(ProjectTable.id, project.id), isNotNull(ProjectTable.time_archived)))
        .returning()
        .get()
        .pipe(Effect.orDie)
      // Clones share a project ID; only replace a canonical directory that is gone.
      const replaced =
        local &&
        previous &&
        previous.canonical !== project.canonical &&
        !(yield* fs.exists(previous.canonical).pipe(Effect.orElseSucceed(() => true)))
          ? yield* db
              .update(ProjectTable)
              .set({ worktree: project.canonical })
              .where(eq(ProjectTable.id, project.id))
              .returning()
              .get()
              .pipe(Effect.orDie)
          : undefined
      const changed = replaced ?? unarchived
      if (changed) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(changed))
      if (local) {
        yield* ProjectIcon.refresh(fs, db, project.id).pipe(
          Effect.flatMap((row) => (row ? bus.publish(ProjectSchema.Event.Updated, fromRow(row)) : Effect.void)),
          Effect.ignoreCause,
          Effect.forkIn(scope),
        )
      }
      if (!project.vcs) return project
      const { main = project.canonical, checkout = project.directory } = project.vcs.git ?? {}
      const directories: Array<{ projectID: ID; directory: AbsolutePath; strategy?: Worktree.StrategyID }> = [
        { projectID: project.id, directory: main },
      ]
      if (checkout !== main)
        directories.push({
          projectID: project.id,
          directory: checkout,
          strategy: project.vcs.type === "git" ? Worktree.StrategyID.make("git") : undefined,
        })
      if (project.directory !== checkout && project.directory !== main) {
        // Earlier resolutions could register the selected subdirectory as an unowned checkout.
        yield* db
          .delete(WorktreeTable)
          .where(and(
            eq(WorktreeTable.project_id, project.id),
            eq(WorktreeTable.directory, project.directory),
            isNull(WorktreeTable.strategy),
          ))
          .run()
          .pipe(Effect.orDie)
      }
      // Commit the selected location's resolution and checkout registration together.
      // The other checkout rows only update the worktree inventory.
      for (const item of directories) {
        const key = item.projectID + "\u0000" + item.directory
        if (announcing.has(key)) continue
        announcing.add(key)
        yield* Effect.gen(function* () {
          const stored = yield* db
            .select({ strategy: WorktreeTable.strategy })
            .from(WorktreeTable)
            .where(and(eq(WorktreeTable.project_id, item.projectID), eq(WorktreeTable.directory, item.directory)))
            .get()
            .pipe(Effect.orDie)
          if (stored) {
            if (!stored.strategy && item.strategy)
              yield* db
                .update(WorktreeTable)
                .set({ strategy: item.strategy })
                .where(and(
                  eq(WorktreeTable.project_id, item.projectID),
                  eq(WorktreeTable.directory, item.directory),
                  isNull(WorktreeTable.strategy),
                ))
                .run()
                .pipe(Effect.orDie)
            return
          }
          const register = () =>
            db
              .insert(WorktreeTable)
              .values({ project_id: item.projectID, directory: item.directory, strategy: item.strategy })
              .onConflictDoNothing()
              .run()
              .pipe(Effect.orDie, Effect.asVoid)
          if (item.directory !== checkout) {
            yield* register()
            yield* bus.publish(Worktree.Event.Updated, { projectID: item.projectID })
            return
          }
          // Checkout membership must not adopt sessions from other directory projects.
          const dirID = directoryID(project.directory)
          yield* bus.publish(
            Worktree.Event.Resolved,
            {
              projectID: item.projectID,
              directory: project.directory,
              previous: project.previous ?? (item.projectID === dirID ? ID.global : dirID),
            },
            { commit: register },
          )
        }).pipe(Effect.ensuring(Effect.sync(() => announcing.delete(key))))
      }
      return project
    })

    const list = Effect.fn("Project.list")(function* (input?: ListInput) {
      const rows = yield* db
        .select()
        .from(ProjectTable)
        .where(input?.archived ? undefined : isNull(ProjectTable.time_archived))
        .orderBy(desc(ProjectTable.time_active), asc(ProjectTable.id))
        .all()
        .pipe(Effect.orDie)
      return rows.map(fromRow)
    })

    const update = Effect.fn("Project.update")(function* (input: UpdateInput) {
      const row = yield* db
        .update(ProjectTable)
        .set({
          worktree: input.canonical,
          name: input.name === undefined ? undefined : input.name || null,
          icon_url_override: input.icon?.override === undefined ? undefined : input.icon.override || null,
          icon_color: input.icon?.color === undefined ? undefined : input.icon.color || null,
          commands:
            input.commands?.start === undefined
              ? undefined
              : input.commands.start
                ? { start: input.commands.start }
                : null,
          time_updated: Date.now(),
        })
        .where(eq(ProjectTable.id, yield* canonicalProjectID(db, input.projectID)))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!row) return yield* new NotFoundError({ projectID: input.projectID })
      const project = fromRow(row)
      yield* bus.publish(ProjectSchema.Event.Updated, project)
      return project
    })

    const activated = new Map<ID, number>()
    const persistActivate = Effect.fn("Project.activate")(function* (projectID: ID, timestamp: number) {
      const row = yield* db
        .update(ProjectTable)
        // Activity is not a metadata edit, so keep time_updated out of the implicit bump.
        .set({ time_active: timestamp, time_updated: sql`${ProjectTable.time_updated}` })
        .where(eq(ProjectTable.id, projectID))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (row) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(row))
    })
    const activate = (projectID: ID, options?: ActivateOptions): Effect.Effect<void> =>
      Effect.suspend(() => {
        const timestamp = now()
        const last = activated.get(projectID)
        if (last !== undefined && timestamp - last < ACTIVATE_INTERVAL) return Effect.void
        activated.set(projectID, timestamp)
        const write = persistActivate(projectID, timestamp)
        return options?.forkIn ? write.pipe(Effect.forkIn(options.forkIn), Effect.asVoid) : write
      })

    const resolve = Effect.fn("Project.resolve")(function* (input: AbsolutePath, options?: ResolveOptions) {
      const local = hostLocal && options?.local !== false
      const save = (project: Resolved) =>
        options?.persist === false ? Effect.succeed(project) : persist(project, local)
      if (!local) {
        return yield* save({
          id: directoryID(input),
          directory: input,
          canonical: input,
          vcs: undefined,
        })
      }
      const resolved = yield* fs.resolve(input)
      const canonical = process.platform === "win32" ? FSUtil.nativePath(resolved) : undefined
      const directory = AbsolutePath.make(canonical ?? resolved)
      const canonicalID = directoryID(directory)
      const stored = storedAbsolutePath(directory)
      const existing = canonical === undefined ? undefined : yield* db
        .select({ id: ProjectTable.id, directory: ProjectTable.worktree })
        .from(ProjectTable)
        .where(stored && /^[\x00-\x7f]*$/.test(stored)
          ? eq(sql`lower(${ProjectTable.worktree})`, stored.toLowerCase())
          : undefined)
        .orderBy(asc(ProjectTable.time_created), asc(ProjectTable.id))
        .all()
        .pipe(Effect.orDie)
      const matching = existing?.filter((row) =>
        row.directory.toLowerCase() === directory.toLowerCase() &&
        row.id === directoryID(row.directory) && FSUtil.nativePath(row.directory) === canonical)
      const preferred = matching?.find((row) => row.id === canonicalID)?.id ?? matching?.[0]?.id ?? canonicalID
      const id = matching && matching.length > 1 && options?.persist !== false
        ? yield* mergeDirectories(directory, preferred, matching.map((row) => row.id))
        : preferred
      const native = yield* fs.up({ targets: [".git", ".hg"], start: directory, mode: "first" }).pipe(
        Effect.map((matches) => matches[0]),
        Effect.orElseSucceed(() => undefined),
      )
      const repository =
        native && path.basename(native) === ".git"
          ? yield* git.repo.discover(AbsolutePath.make(path.dirname(native)))
          : undefined
      const main =
        repository &&
        (repository.gitDirectory === repository.commonDirectory
          ? repository.worktree
          : yield* git.worktree.list(repository).pipe(
              Effect.map((items) => items.find((item) => item.kind === "main")?.directory ?? repository.worktree),
              Effect.orElseSucceed(() => repository.worktree),
            ))
      return yield* save({
        id,
        directory,
        canonical: directory,
        vcs:
          repository && main
            ? { type: "git", store: repository.commonDirectory, git: { checkout: repository.worktree, main } }
            : native && path.basename(native) === ".hg"
              ? { type: "hg", store: AbsolutePath.make(native) }
              : undefined,
      })
    })

    const sweep = Effect.fn("Project.sweep")(function* () {
      if (!hostLocal) return
      const cutoff = Date.now() - Duration.toMillis(SWEEP_INTERVAL)
      // Projects touched since the cutoff are left alone. Checking again in the update means a
      // resolve that moves the canonical directory mid-sweep bumps time_updated and wins.
      const idle = and(
        isNull(ProjectTable.time_archived),
        lt(ProjectTable.time_updated, cutoff),
        lt(ProjectTable.time_active, cutoff),
      )
      const projects = yield* db
        .select({ id: ProjectTable.id, canonical: ProjectTable.worktree })
        .from(ProjectTable)
        .where(and(idle, ne(ProjectTable.id, ID.global)))
        .all()
        .pipe(Effect.orDie)
      const worktrees = yield* db.select().from(WorktreeTable).all().pipe(Effect.orDie)
      // Treat unreadable paths as present so transient filesystem errors never archive a Project.
      const exists = (directory: AbsolutePath) => fs.exists(directory).pipe(Effect.orElseSucceed(() => true))
      yield* Effect.forEach(
        projects,
        Effect.fnUntraced(function* (project) {
          if (yield* exists(project.canonical)) return
          const known = worktrees.filter(
            (item) => item.project_id === project.id && item.directory !== project.canonical,
          )
          // Directory projects keep their own identity even if another checkout survives.
          const surviving = project.id === directoryID(project.canonical)
            ? []
            : yield* Effect.filter(known, (item) => exists(item.directory))
          // Linked worktrees carry a strategy; only another main checkout can become the canonical directory.
          const main = surviving.find((item) => !item.strategy)
          if (!main && surviving.length) return
          const row = yield* db
            .update(ProjectTable)
            .set(
              main
                ? { worktree: main.directory }
                : { time_archived: Date.now(), time_updated: sql`${ProjectTable.time_updated}` },
            )
            .where(and(eq(ProjectTable.id, project.id), idle))
            .returning()
            .get()
            .pipe(Effect.orDie)
          if (row) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(row))
        }),
        { concurrency: 8, discard: true },
      )
    })

    return Service.of({ list, update, activate, resolve, sweep })
  }),
)

export function configured(options?: Options) {
  return makeGlobalNode({
    service: Service,
    layer: options?.now ? layer.pipe(Layer.provide(Layer.succeed(Now, options.now))) : layer,
    deps: [Bus.node, EnvironmentHost.node, Database.node, FSUtil.node, Git.node],
  })
}

export const node = configured()

export const sweepNode = makeGlobalNode({
  name: "project-archive-sweep",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* EnvironmentHost.Service
      if (!host.available) return
      const project = yield* Service
      yield* project
        .sweep()
        .pipe(
          Effect.ignoreCause({ log: "Error", message: "Project archive sweep failed" }),
          Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
          Effect.forkScoped,
        )
    }),
  ),
  deps: [EnvironmentHost.node, node],
})
