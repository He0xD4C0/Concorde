import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261206115407_session_tool_output",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_tool_output\` (
          \`session_id\` text NOT NULL,
          \`message_id\` text NOT NULL,
          \`call_id\` text NOT NULL,
          \`data\` blob NOT NULL,
          CONSTRAINT \`session_tool_output_pk\` PRIMARY KEY(\`session_id\`, \`message_id\`, \`call_id\`),
          CONSTRAINT \`fk_session_tool_output_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_session_tool_output_message_id_session_message_id_fk\` FOREIGN KEY (\`message_id\`) REFERENCES \`session_message\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        INSERT OR IGNORE INTO session_tool_output (session_id, message_id, call_id, data)
        SELECT session_id, message_id, call_id, CAST(json_extract(data, '$.state.metadata.concordeFullText') AS BLOB)
        FROM session_part
        WHERE type = 'tool' AND call_id IS NOT NULL AND json_type(data, '$.state.metadata.concordeFullText') = 'text'
      `)
      yield* tx.run(`
        INSERT OR IGNORE INTO session_tool_output (session_id, message_id, call_id, data)
        SELECT m.session_id, m.id, json_extract(p.value, '$.id'),
               CAST(json_extract(p.value, '$.state.metadata.concordeFullText') AS BLOB)
        FROM session_message m, json_each(m.data, '$.content') p
        WHERE m.type = 'assistant' AND json_extract(p.value, '$.type') = 'tool'
          AND json_type(p.value, '$.state.metadata.concordeFullText') = 'text'
      `)
      yield* tx.run(`
        INSERT OR IGNORE INTO session_tool_output (session_id, message_id, call_id, data)
        SELECT m.session_id, m.id, json_extract(e.data, '$.id'),
               CAST(json_extract(e.data, '$.metadata.concordeFullText') AS BLOB)
        FROM event e
        JOIN session_message m ON m.id = json_extract(e.data, '$.assistantMessageID') AND m.session_id = e.aggregate_id
        WHERE e.type = 'session.tool.success.2' AND json_type(e.data, '$.metadata.concordeFullText') = 'text'
      `)
      yield* tx.run(`
        UPDATE session_part
        SET data = json_set(json_remove(data, '$.state.metadata.concordeFullText'), '$.state.metadata.concordeOutputStored', json('true'))
        WHERE type = 'tool' AND call_id IS NOT NULL AND json_type(data, '$.state.metadata.concordeFullText') = 'text'
      `)
      yield* tx.run(`
        UPDATE session_message AS m
        SET data = json_set(m.data, '$.content', (
          SELECT json_group_array(json(CASE WHEN json_extract(p.value, '$.type') = 'tool'
            AND json_type(p.value, '$.state.metadata.concordeFullText') = 'text'
            THEN json_set(json_remove(p.value, '$.state.metadata.concordeFullText'), '$.state.metadata.concordeOutputStored', json('true'))
            ELSE p.value END))
          FROM json_each(m.data, '$.content') p
        ))
        WHERE m.type = 'assistant' AND EXISTS (
          SELECT 1 FROM json_each(m.data, '$.content') p
          WHERE json_extract(p.value, '$.type') = 'tool' AND json_type(p.value, '$.state.metadata.concordeFullText') = 'text'
        )
      `)
      yield* tx.run(`
        UPDATE event
        SET data = json_set(json_remove(data, '$.metadata.concordeFullText'), '$.metadata.concordeOutputStored', json('true'))
        WHERE type = 'session.tool.success.2' AND json_type(data, '$.metadata.concordeFullText') = 'text'
      `)
    })
  },
}

export default migration
