import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { collectBoundedResponseBody } from "../../tool/http-body.js"

const SearchResponse = Schema.fromJsonString(Schema.Struct({
  results: Schema.Array(Schema.Struct({
    url: Schema.String,
    title: Schema.optional(Schema.NullOr(Schema.String)),
    content: Schema.optional(Schema.NullOr(Schema.String)),
  })),
}))

export const searxng = (http: HttpClient.HttpClient, base: string | undefined, query: string) =>
  Effect.gen(function* () {
    const target = base && URL.parse(base)
    if (!target || !["http:", "https:"].includes(target.protocol) || target.username || target.password)
      return yield* Effect.fail(new Error("Enter an HTTP(S) SearXNG instance URL in provider settings."))
    target.pathname = target.pathname.replace(/\/+$/, "")
    if (!target.pathname.endsWith("/search")) target.pathname = target.pathname.replace(/\/$/, "") + "/search"
    target.hash = ""
    target.searchParams.set("q", query)
    target.searchParams.set("format", "json")
    const response = yield* HttpClient.withScope(http).execute(HttpClientRequest.get(target.href).pipe(HttpClientRequest.acceptJson))
    if (response.status === 403) return yield* Effect.fail(new Error("SearXNG returned HTTP 403. Check access and enable json under search.formats on the instance."))
    if (response.status < 200 || response.status > 299) return yield* Effect.fail(new Error("SearXNG returned HTTP " + response.status))
    const bytes = yield* collectBoundedResponseBody(response, 1024 * 1024, () => new Error("SearXNG response exceeds 1 MiB."))
    const result = yield* Schema.decodeUnknownEffect(SearchResponse)(bytes.toString("utf8")).pipe(
      Effect.mapError(() => new Error("Invalid SearXNG JSON response. Enable json under search.formats on the instance.")),
    )
    return result.results.filter((item) => {
      const link = URL.parse(item.url)
      return link?.protocol === "https:" || link?.protocol === "http:"
    }).slice(0, 8).map((item) => ({
      url: item.url,
      ...(item.title == null ? {} : { title: item.title }),
      ...(item.content == null ? {} : { content: item.content }),
      time: {},
    }))
  }).pipe(Effect.scoped, Effect.timeoutOrElse({
    duration: "25 seconds", orElse: () => Effect.fail(new Error("SearXNG request timed out.")),
  }))
