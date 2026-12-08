import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261203000000_session_concorde",
  up(tx) {
    return tx.run("ALTER TABLE session_v2 ADD COLUMN concorde text").pipe(Effect.asVoid)
  },
}

export default migration
