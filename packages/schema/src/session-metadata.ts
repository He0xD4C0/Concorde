import { Schema } from "effect"
import { Model } from "./model.js"
import { optional } from "./schema.js"

export const SessionConcorde = Schema.Struct({
  access: Schema.Literals(["workspace", "full"]),
  workerModel: optional(Model.Ref),
}).annotate({ identifier: "Session.Concorde" })
export type SessionConcorde = typeof SessionConcorde.Type

/**
 * Host-supplied session annotations, durable and opaque to core. Keys are
 * arbitrary; values must be JSON-serializable. Children and forks inherit
 * the parent's current metadata unless the creator supplies its own.
 */
export const SessionMetadata = Schema.Record(Schema.String, Schema.Json).annotate({
  identifier: "Session.Metadata",
})
export type SessionMetadata = typeof SessionMetadata.Type
