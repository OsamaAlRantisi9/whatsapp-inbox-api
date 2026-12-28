import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { migrate, openDb } from './db.ts'
import { openLimiter, openQueue } from './redis.ts'

const config = readConfig()
const db = openDb(config.DATABASE_URL)
await migrate(db)
const queue = openQueue(config.REDIS_URL)
const limiter = openLimiter(config.REDIS_URL, 60)

const app = createApp({ db, config, addToQueue: queue.add, allows: limiter.allows })
const server = app.listen(config.PORT, () => console.log(`API on port ${config.PORT}`))

// Finish the open requests, then close everything.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(async () => {
      limiter.close()
      await queue.close()
      await db.end()
    })
  })
}
