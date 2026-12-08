import { and, eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database.js"
import type { SessionMessage } from "./message.js"
import type { SessionSchema } from "./schema.js"
import { SessionToolOutputTable } from "./sql.js"

type DB = Database.Interface["db"]
export type Call = { sessionID: SessionSchema.ID; messageID: SessionMessage.ID; callID: string }
const PAGE_BYTES = 4096

export const save = (db: DB, call: Call, text: string) =>
  db
    .insert(SessionToolOutputTable)
    .values({ session_id: call.sessionID, message_id: call.messageID, call_id: call.callID, data: Buffer.from(text) })
    .onConflictDoUpdate({
      target: [SessionToolOutputTable.session_id, SessionToolOutputTable.message_id, SessionToolOutputTable.call_id],
      set: { data: sql`excluded.data` },
    })
    .run()
    .pipe(Effect.orDie, Effect.asVoid)

export const read = Effect.fnUntraced(function* (db: DB, call: Call, offset: number) {
  const row = yield* db
    .select({
      bytes: sql<Uint8Array>`substr(${SessionToolOutputTable.data}, ${offset + 1}, ${PAGE_BYTES + 3})`,
      total: sql<number>`length(${SessionToolOutputTable.data})`,
    })
    .from(SessionToolOutputTable)
    .where(
      and(
        eq(SessionToolOutputTable.session_id, call.sessionID),
        eq(SessionToolOutputTable.message_id, call.messageID),
        eq(SessionToolOutputTable.call_id, call.callID),
      ),
    )
    .get()
    .pipe(Effect.orDie)
  if (!row) return
  // The cursor is a byte offset. Finish the code point at the page boundary.
  let end = Math.min(PAGE_BYTES, row.bytes.length)
  while (end < row.bytes.length && (row.bytes[end] & 0xc0) === 0x80) end++
  return {
    text: Buffer.from(row.bytes.buffer, row.bytes.byteOffset, end).toString("utf8"),
    total: row.total,
    nextOffset: offset + end < row.total ? offset + end : null,
  }
})
