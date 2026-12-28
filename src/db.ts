import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'
import type { Category, Sorting } from './sorting.ts'
import type { IncomingMessage } from './webhook.ts'

export function openDb(url: string): pg.Pool {
  const db = new pg.Pool({ connectionString: url, max: 10 })
  // Without this, a lost idle connection would stop the whole program.
  db.on('error', (error) => console.error('Database connection lost:', error.message))
  return db
}

/** Runs each file in migrations/ once. The lock makes a second program wait instead of running them too. */
export async function migrate(db: pg.Pool): Promise<void> {
  const folder = new URL('../migrations/', import.meta.url)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(20261229)')
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)')
    for (const name of (await readdir(folder)).filter((file) => file.endsWith('.sql')).sort()) {
      const added = await client.query('INSERT INTO migrations VALUES ($1) ON CONFLICT DO NOTHING', [name])
      if (added.rowCount) await client.query(await readFile(new URL(name, folder), 'utf8'))
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

/** Gives back the new id, or null when this message is already saved. */
export async function saveMessage(db: pg.Pool, message: IncomingMessage): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO messages (whatsapp_id, from_phone, from_name, kind, body, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (whatsapp_id) DO NOTHING
     RETURNING id`,
    [message.whatsappId, message.fromPhone, message.fromName, message.kind, message.body, message.sentAt],
  )
  return rows[0]?.id ?? null
}

export async function readWaitingBody(db: pg.Pool, id: string): Promise<string | null> {
  const { rows } = await db.query<{ body: string }>('SELECT body FROM messages WHERE id = $1 AND sorted_at IS NULL', [id])
  return rows[0]?.body ?? null
}

/** Saves the first result only, so running the same job twice changes nothing. */
export async function saveSorting(db: pg.Pool, id: string, sorting: Sorting): Promise<void> {
  await db.query(
    `UPDATE messages SET category = $2, urgent = $3, sorted_by = $4, sorted_at = now()
     WHERE id = $1 AND sorted_at IS NULL`,
    [id, sorting.category, sorting.urgent, sorting.sortedBy],
  )
}

/** Messages that were saved but never sorted, for example because Redis was down at that moment. */
export async function findForgotten(db: pg.Pool, olderThanSeconds: number): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM messages WHERE sorted_at IS NULL AND received_at < now() - make_interval(secs => $1)
     ORDER BY received_at LIMIT 500`,
    [olderThanSeconds],
  )
  return rows.map((row) => row.id)
}

/** One page of the inbox, newest first. `before` is the last id of the page before. */
export async function listMessages(db: pg.Pool, filter: { category?: Category; before?: string; limit: number }) {
  const { rows } = await db.query(
    `SELECT id, from_phone AS "fromPhone", from_name AS "fromName", kind, body, sent_at AS "sentAt",
            category, urgent, sorted_by AS "sortedBy"
     FROM messages
     WHERE ($1::text IS NULL OR category = $1)
       AND ($2::uuid IS NULL OR (sent_at, id) < (SELECT sent_at, id FROM messages WHERE id = $2))
     ORDER BY sent_at DESC, id DESC
     LIMIT $3`,
    [filter.category ?? null, filter.before ?? null, filter.limit],
  )
  return rows
}
