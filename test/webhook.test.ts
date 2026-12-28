import { describe, expect, it } from 'vitest'
import { isSignedByWhatsApp, readMessages } from '../src/webhook.ts'
import { delivery, secret, sign } from './helpers.ts'

describe('the signature', () => {
  const body = Buffer.from('{"text":"مرحبا"}')

  it('accepts what WhatsApp signed', () => {
    expect(isSignedByWhatsApp(body, sign(body), secret)).toBe(true)
  })

  it.each([
    ['another secret', sign(body, 'someone-else-secret')],
    ['no signature', undefined],
    ['an empty signature', ''],
    ['half a signature', sign(body).slice(0, 40)],
    ['the signature of another body', sign('{"text":"x"}')],
  ])('refuses %s', (_name, header) => {
    expect(isSignedByWhatsApp(body, header, secret)).toBe(false)
  })
})

describe('reading a delivery', () => {
  it('takes the text, the sender and the time', () => {
    expect(readMessages(delivery({ id: 'wamid.1', body: 'بدي موعد' }))).toEqual({
      skipped: 0,
      messages: [
        {
          whatsappId: 'wamid.1',
          fromPhone: '962790000001',
          fromName: 'Lina',
          kind: 'text',
          body: 'بدي موعد',
          sentAt: new Date(1798500000 * 1000),
        },
      ],
    })
  })

  it('takes every message of one delivery', () => {
    expect(readMessages(delivery({ id: 'a' }, { id: 'b' })).messages.map((m) => m.whatsappId)).toEqual(['a', 'b'])
  })

  it('keeps an image as a message without text', () => {
    expect(readMessages(delivery({ id: 'a', type: 'image' })).messages[0]).toMatchObject({ kind: 'image', body: '' })
  })

  it('keeps the good message when the one next to it is broken', () => {
    const payload = delivery({ id: 'good' }, { id: 'bad' })
    delete (payload.entry[0]!.changes[0]!.value.messages[1] as { from?: string }).from
    expect(readMessages(payload)).toMatchObject({ skipped: 1, messages: [{ whatsappId: 'good' }] })
  })

  it('finds no messages in "your reply was read"', () => {
    const payload = { entry: [{ changes: [{ value: { statuses: [{ id: 'x', status: 'read' }] } }] }] }
    expect(readMessages(payload)).toEqual({ messages: [], skipped: 0 })
  })

  it.each([null, 'text', 5, {}, { entry: 'no' }])('does not fail on %j', (payload) => {
    expect(readMessages(payload)).toEqual({ messages: [], skipped: 1 })
  })
})
