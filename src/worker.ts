import { readConfig } from './config.ts'
import { findForgotten, migrate, openDb, readWaitingBody, saveSorting } from './db.ts'
import { openQueue, startWorker } from './redis.ts'
import { sortMessage } from './sorting.ts'
import type { LlmSettings } from './sorting.ts'

const config = readConfig()
const db = openDb(config.DATABASE_URL)
await migrate(db)
const queue = openQueue(config.REDIS_URL)
const llm: LlmSettings | undefined = config.LLM_API_URL
  ? { url: config.LLM_API_URL, key: config.LLM_API_KEY!, model: config.LLM_MODEL! }
  : undefined

const worker = startWorker(config.REDIS_URL, async (id) => {
  const body = await readWaitingBody(db, id)
  if (body !== null) await saveSorting(db, id, await sortMessage(body, llm))
})

// Once a minute: put back the messages that were saved while Redis was down.
const sweep = setInterval(async () => {
  try {
    for (const id of await findForgotten(db, 60)) await queue.add(id)
  } catch (error) {
    console.error('Could not look for forgotten messages:', error instanceof Error ? error.message : error)
  }
}, 60_000)
console.log(`Worker started, sorting with ${llm ? 'the model' : 'keywords'}`)

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    clearInterval(sweep)
    await worker.close()
    await queue.close()
    await db.end()
  })
}
