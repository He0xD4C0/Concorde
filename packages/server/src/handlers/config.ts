import { Config } from "@opencode/core/config"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { Document } from "@opencode/schema/config"
import { ShellSelect } from "@opencode/core/shell/select"
import { Context, Effect, Option, Semaphore } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ConfigHandler = HttpApiBuilder.group(Api, "server.config", (handlers) => Effect.gen(function* () {
  const locations = yield* LocationServiceMap.Service
  const write = Semaphore.makeUnsafe(1)
  return handlers
    .handle("config.get", () =>
      Config.Service.use((config) =>
        config.entries().pipe(
          Effect.map((entries) =>
            entries.map((entry) =>
              entry.type === "document" && config.isUserConfigDocument?.(entry.path)
                ? new Document({ ...entry, writable: true })
                : entry,
            ),
          ),
        ),
      ),
    )
    .handle(
      "config.update",
      Effect.fn(function* (ctx) {
        const config = yield* Config.Service
        if (!config.update) return yield* Effect.die(new Error("Config updates are unavailable"))
        yield* config.update(ctx.payload).pipe(
          Effect.catchTag("FileSystemError", (error) =>
            error.cause instanceof Config.UnsavedMcpServer || error.cause instanceof Config.InvalidCompatibleProviderEdit
              ? Effect.fail(new InvalidRequestError({ message: error.cause.message }))
              : Effect.die(error),
          ),
          Effect.catchTag("PlatformError", Effect.die),
        )
        yield* Effect.gen(function* () {
          const configs = new Set([config])
          for (const ref of yield* locations.keys) {
            for (const context of yield* locations.cachedContexts(ref)) {
              const cached = Context.getOption(context, Config.Service)
              if (Option.isSome(cached)) configs.add(cached.value)
            }
          }
          yield* Effect.forEach(configs, (instance) => instance.refresh?.() ?? Effect.void, { discard: true })
        }).pipe(Effect.scoped)
      }, write.withPermit),
    )
    .handle(
      "config.shells",
      Effect.fn(function* () {
        const shell = yield* ShellSelect.Service
        if (!shell.list) return yield* Effect.die(new Error("Shell discovery is unavailable"))
        return yield* shell.list()
      }),
    )
}))
