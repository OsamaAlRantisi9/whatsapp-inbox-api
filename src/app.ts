import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'
import type { ErrorRequestHandler } from 'express'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Config } from './config.ts'
import { listMessages, saveMessage } from './db.ts'
import { categories } from './sorting.ts'
import { isSignedByWhatsApp, readMessages } from './webhook.ts'

export interface AppParts {
  db: Pool
  config: Pick<Config, 'WHATSAPP_APP_SECRET' | 'WHATSAPP_VERIFY_TOKEN' | 'INBOX_API_KEY'>
  addToQueue: (id: string) => Promise<void>
  allows: (address: string) => Promise<boolean>
}

const pageSchema = z.object({
  category: z.enum(categories).optional(),
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

const sha256 = (text: string) => createHash('sha256').update(text).digest()
const same = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b))

export function createApp({ db, config, addToQueue, allows }: AppParts) {
  const app = express()
  app.disable('x-powered-by')

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1')
    res.json({ ok: true })
  })

  // WhatsApp calls this once, when the address is saved in the Meta app.
  app.get('/webhook', (req, res) => {
    const token = req.query['hub.verify_token']
    if (req.query['hub.mode'] === 'subscribe' && typeof token === 'string' && same(token, config.WHATSAPP_VERIFY_TOKEN)) {
      res.type('text').send(String(req.query['hub.challenge'] ?? ''))
      return
    }
    res.sendStatus(403)
  })

  // Save first, answer fast, sort later. An error here gives 500, and WhatsApp sends the message again.
  app.post('/webhook', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    if (!isSignedByWhatsApp(raw, req.get('x-hub-signature-256'), config.WHATSAPP_APP_SECRET)) {
      res.sendStatus(401)
      return
    }
    const { messages, skipped } = readMessages(JSON.parse(raw.toString('utf8')))
    if (skipped) console.warn(`Skipped ${skipped} item(s) with a shape this program does not know`)
    for (const message of messages) {
      const id = await saveMessage(db, message)
      if (!id) continue
      // The message is safe in the database. If Redis is down, the worker finds it later.
      await addToQueue(id).catch((error: Error) => console.error(`Message ${id} is saved but not queued:`, error.message))
    }
    res.sendStatus(200)
  })

  app.get('/messages', async (req, res) => {
    if (!(await allows(req.ip ?? 'unknown'))) {
      res.status(429).json({ error: 'Too many requests, try again in a minute' })
      return
    }
    const key = req.get('authorization')?.replace(/^Bearer /, '') ?? ''
    if (!same(key, config.INBOX_API_KEY)) {
      res.status(401).json({ error: 'Wrong or missing key' })
      return
    }
    const page = pageSchema.safeParse(req.query)
    if (!page.success) {
      res.status(400).json({ error: page.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
      return
    }
    const messages = await listMessages(db, page.data)
    res.json({ messages, next: messages.length === page.data.limit ? messages.at(-1).id : null })
  })

  // The details go to the log, never to the caller.
  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof SyntaxError ? 400 : Number(error.status) || 500
    if (status >= 500) console.error(error)
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : 'Bad request' })
  }
  app.use(onError)
  return app
}
