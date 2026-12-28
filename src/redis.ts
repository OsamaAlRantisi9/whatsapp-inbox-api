import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'

const queueName = 'sort-message'
const bullConnection = (url: string) => new Redis(url, { maxRetriesPerRequest: null })

export function openQueue(url: string) {
  const connection = bullConnection(url)
  connection.on('error', (error) => console.error('Redis:', error.message))
  const queue = new Queue(queueName, { connection })
  queue.on('error', () => {}) // already written by the line above
  return {
    /** The message id is also the job id, so the same message is never in the queue twice. */
    async add(id: string): Promise<void> {
      const job = queue.add('sort', {}, {
        jobId: id,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        // The database remembers what is done, so a finished job can go.
        removeOnComplete: true,
        removeOnFail: true,
      })
      job.catch(() => {})
      let timer: NodeJS.Timeout | undefined
      const tooLong = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis did not answer in 2 seconds')), 2000)
      })
      await Promise.race([job, tooLong]).finally(() => clearTimeout(timer))
    },
    async close() {
      await queue.close()
      connection.disconnect()
    },
  }
}

export function startWorker(url: string, sort: (id: string) => Promise<void>) {
  const connection = bullConnection(url)
  connection.on('error', (error) => console.error('Redis:', error.message))
  const worker = new Worker(queueName, (job) => sort(job.id!), { connection, concurrency: 5 })
  worker.on('error', () => {})
  worker.on('failed', (job, error) => console.error(`Message ${job?.id} failed, try ${job?.attemptsMade}:`, error.message))
  return {
    async close() {
      await worker.close() // waits for the jobs that are running
      connection.disconnect()
    },
  }
}

/** Counts requests per address in windows of one minute. All copies of the API share the count. */
export function openLimiter(url: string, perMinute: number) {
  const redis = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false })
  redis.on('error', (error) => console.error('Redis:', error.message))
  return {
    async allows(address: string): Promise<boolean> {
      const key = `limit:${address}:${Math.floor(Date.now() / 60_000)}`
      try {
        const results = await redis.multi().incr(key).expire(key, 120).exec()
        return Number(results?.[0]?.[1]) <= perMinute
      } catch {
        return true // without Redis the team can still read its messages
      }
    },
    close: () => redis.disconnect(),
  }
}
