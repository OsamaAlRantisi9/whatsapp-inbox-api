import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { openLimiter, openQueue, startWorker } from '../src/redis.ts'

const url = process.env.REDIS_URL
const closers: (() => unknown)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

// These need a real Redis. In CI there is one, so there they can never be skipped.
const withRedis = it.skipIf(!url && !process.env.CI)

withRedis('the worker gets each message once', async () => {
  const queue = openQueue(url!)
  closers.push(queue.close)
  const id = randomUUID()
  await Promise.all([queue.add(id), queue.add(id), queue.add(id)])

  const sorted: string[] = []
  closers.push(startWorker(url!, async (job) => void sorted.push(job)).close)
  await vi.waitFor(() => expect(sorted).toContain(id), 5000)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(sorted.filter((job) => job === id)).toHaveLength(1)
})

withRedis('a job that fails is tried again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const queue = openQueue(url!)
  closers.push(queue.close)
  const id = randomUUID()
  let tries = 0
  closers.push(
    startWorker(url!, async (job) => {
      if (job === id && ++tries === 1) throw new Error('the database was busy')
    }).close,
  )
  await queue.add(id)
  await vi.waitFor(() => expect(tries).toBe(2), 5000)
})

withRedis('the limit counts each address apart', async () => {
  const limiter = openLimiter(url!, 2)
  closers.push(limiter.close)
  await vi.waitFor(async () => {
    // The connection opens in the background. Until then every request passes.
    const probe = randomUUID()
    const answers = [await limiter.allows(probe), await limiter.allows(probe), await limiter.allows(probe)]
    expect(answers).toEqual([true, true, false])
  }, 5000)
  expect(await limiter.allows(randomUUID())).toBe(true)
})

it('without Redis, adding fails fast and reading still works', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const nowhere = 'redis://127.0.0.1:1'
  const queue = openQueue(nowhere)
  const limiter = openLimiter(nowhere, 1)
  closers.push(limiter.close)
  const start = Date.now()
  await expect(queue.add(randomUUID())).rejects.toThrow('did not answer')
  expect(Date.now() - start).toBeLessThan(4000)
  expect([await limiter.allows('a'), await limiter.allows('a')]).toEqual([true, true])
})
