import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.ts'
import { findForgotten, migrate, openDb, readWaitingBody, saveSorting } from '../src/db.ts'
import { delivery, secret, sign } from './helpers.ts'

const db = openDb(process.env.DATABASE_URL ?? 'postgres://inbox:inbox@localhost:5432/inbox')
const config = { WHATSAPP_APP_SECRET: secret, WHATSAPP_VERIFY_TOKEN: 'test-verify-token-01', INBOX_API_KEY: 'test-inbox-key-00001' }
const addToQueue = vi.fn(async (_id: string) => {})
const allows = vi.fn(async (_address: string) => true)
const app = createApp({ db, config, addToQueue, allows })

const send = (payload: unknown, signature?: string) => {
  const body = JSON.stringify(payload)
  return request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', signature ?? sign(body)).send(body)
}
const inbox = (query = '') => request(app).get('/messages' + query).set('authorization', `Bearer ${config.INBOX_API_KEY}`)
const count = async () => Number((await db.query('SELECT count(*) FROM messages')).rows[0].count)

beforeAll(() => migrate(db))
beforeEach(async () => {
  vi.clearAllMocks()
  addToQueue.mockResolvedValue()
  allows.mockResolvedValue(true)
  await db.query('TRUNCATE messages')
})
afterAll(() => db.end())

describe('when WhatsApp checks the address', () => {
  const check = (token: string) => request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '12345' })

  it('sends the number back for the right token', async () => {
    const res = await check(config.WHATSAPP_VERIFY_TOKEN)
    expect([res.status, res.text]).toEqual([200, '12345'])
  })
  it('refuses a wrong token', async () => {
    expect((await check('wrong')).status).toBe(403)
  })
})

describe('when a message arrives', () => {
  it('saves it and puts it in the queue', async () => {
    expect((await send(delivery({ id: 'a', body: 'مرحبا' }))).status).toBe(200)
    const { body } = await inbox()
    expect(body.messages).toMatchObject([{ fromPhone: '962790000001', fromName: 'Lina', body: 'مرحبا', category: null }])
    expect(addToQueue).toHaveBeenCalledExactlyOnceWith(body.messages[0].id)
  })

  it('saves nothing without a real signature', async () => {
    expect((await send(delivery({ id: 'a' }), sign('something else'))).status).toBe(401)
    expect(await count()).toBe(0)
  })

  it('saves the same message once, even when it arrives 20 times together', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => send(delivery({ id: 'a' }))))
    expect(answers.every((res) => res.status === 200)).toBe(true)
    expect(await count()).toBe(1)
    expect(addToQueue).toHaveBeenCalledTimes(1)
  })

  it('keeps the message when Redis is down, and finds it later', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    addToQueue.mockRejectedValue(new Error('Redis is down'))
    expect((await send(delivery({ id: 'a' }))).status).toBe(200)
    expect(log).toHaveBeenCalledOnce()
    log.mockRestore()

    expect(await findForgotten(db, 60)).toEqual([]) // too new, it may still be in the queue
    await db.query(`UPDATE messages SET received_at = now() - interval '2 minutes'`)
    expect(await findForgotten(db, 60)).toHaveLength(1)
  })

  it('answers 500 when the database fails, so WhatsApp sends it again', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = createApp({ db: { query: async () => { throw new Error('secret detail') } } as never, config, addToQueue, allows })
    const body = JSON.stringify(delivery({ id: 'a' }))
    const res = await request(broken).post('/webhook').set('x-hub-signature-256', sign(body)).set('content-type', 'application/json').send(body)
    expect(res.status).toBe(500)
    expect(res.text).not.toContain('secret detail')
    log.mockRestore()
  })

  it('answers 400 to signed text that is not JSON', async () => {
    const res = await request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', sign('{oops')).send('{oops')
    expect(res.status).toBe(400)
  })
})

describe('saving the result', () => {
  it('keeps the first result when a job runs twice', async () => {
    await send(delivery({ id: 'a', body: 'hi' }))
    const id = addToQueue.mock.calls[0]![0]
    expect(await readWaitingBody(db, id)).toBe('hi')
    await saveSorting(db, id, { category: 'question', urgent: false, sortedBy: 'model' })
    await saveSorting(db, id, { category: 'complaint', urgent: true, sortedBy: 'keywords' })
    expect((await inbox()).body.messages[0]).toMatchObject({ category: 'question', urgent: false, sortedBy: 'model' })
    expect(await readWaitingBody(db, id)).toBeNull()
  })
})

describe('the inbox', () => {
  it('needs the key', async () => {
    expect((await request(app).get('/messages')).status).toBe(401)
    expect((await inbox().set('authorization', 'Bearer wrong')).status).toBe(401)
  })

  it('stops an address that asks too often', async () => {
    allows.mockResolvedValue(false)
    expect((await inbox()).status).toBe(429)
  })

  it('shows every message once across the pages, also when the times are equal', async () => {
    await send(delivery({ id: 'a', body: 'old', at: 100 }, { id: 'b', at: 200 }, { id: 'c', at: 200 }, { id: 'd', at: 200 }, { id: 'e', body: 'new', at: 300 }))
    const seen: string[] = []
    let next: string | null = null
    do {
      const { body } = await inbox('?limit=2' + (next ? `&before=${next}` : ''))
      seen.push(...body.messages.map((m: { id: string }) => m.id))
      next = body.next
    } while (next)
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
    const { messages } = (await inbox()).body
    expect([messages[0].body, messages[4].body]).toEqual(['new', 'old'])
  })

  it('shows one category', async () => {
    await send(delivery({ id: 'a' }, { id: 'b' }))
    await saveSorting(db, addToQueue.mock.calls[1]![0], { category: 'booking', urgent: false, sortedBy: 'keywords' })
    expect((await inbox('?category=booking')).body.messages).toHaveLength(1)
    expect((await inbox('?category=complaint')).body.messages).toHaveLength(0)
  })

  it.each(['?category=spam', '?limit=0', '?limit=101', '?before=1'])('refuses %s', async (query) => {
    expect((await inbox(query)).status).toBe(400)
  })
})

it('runs each migration once, also when two programs start together', async () => {
  await expect(Promise.all([migrate(db), migrate(db)])).resolves.toBeDefined()
})
