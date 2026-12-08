export * as ConfigWebSearch from "./websearch.js"

import { Schema } from "effect"
import { optional } from "../schema.js"
import { WebSearch } from "../websearch.js"

export class Info extends Schema.Class<Info>("ConfigWebSearch.Info")({
  url: Schema.String.pipe(optional).annotate({ description: "Base URL of the selected SearXNG instance" }),
  provider: Schema.Union([
    Schema.Literal("random").annotate({
      description:
        "Reuse a randomly selected provider until it is rate limited, then switch to another available provider.",
    }),
    WebSearch.ID,
  ]),
}) {}

export const Selection = Schema.Union([Schema.Literal(false), Info])
export type Selection = typeof Selection.Type
