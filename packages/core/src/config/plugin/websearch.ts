export * as ConfigWebSearchPlugin from "./websearch.js"

import { define } from "@opencode/plugin/effect/plugin"
import type { Entry } from "@opencode/schema/config"
import { Effect } from "effect"
import { HttpClient } from "effect/http"
import { searxng } from "../../plugin/websearch/searxng.js"
import { Config } from "../../config.js"
import { ConfigEntryObserver } from "./entry-observer.js"

export const Plugin = define({
  id: "opencode.config.websearch",
  effect: Effect.fn(function* (ctx) {
    const http = yield* HttpClient.HttpClient
    const config = yield* Config.Service
    const select = (entries: readonly Entry[]) => Config.latest(
      entries.filter((entry) => entry.type === "document" && config.isUserConfigDocument?.(entry.path)),
      "websearch",
    )
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, ctx.websearch.reload(), select, { synchronize: true })
    yield* ctx.websearch.transform((websearch) => {
      const selection = select(loaded.entries)
      if (selection === false) websearch.default.set(false)
      if (!selection) return
      if (selection.provider === "searxng")
        websearch.add({ id: "searxng", name: "SearXNG", execute: ({ query }) => searxng(http, selection.url, query) })
      if (selection.provider === "native")
        websearch.add({
          id: "native",
          name: "Model-native search",
          execute: () => Effect.fail(new Error("Native search is unavailable on this model route. Select a search API or SearXNG in provider settings.")),
        })
      websearch.default.set(selection.provider)
    })
  }),
})
