import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

/** WhatsApp signs the exact bytes it sends. Anyone can find our address, but only WhatsApp has the secret. */
export function isSignedByWhatsApp(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  const expected = Buffer.from('sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex'))
  const received = Buffer.from(header ?? '')
  return received.length === expected.length && timingSafeEqual(received, expected)
}

export interface IncomingMessage {
  whatsappId: string
  fromPhone: string
  fromName: string | null
  kind: string
  body: string
  sentAt: Date
}

const messageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  timestamp: z.string().regex(/^\d{1,12}$/),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
})

const payloadSchema = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string() }).optional() })).optional(),
            messages: z.array(z.unknown()).optional(),
          }),
        }),
      ),
    }),
  ),
})

/** One delivery can hold several messages, or none (for example "your reply was read"). */
export function readMessages(payload: unknown): { messages: IncomingMessage[]; skipped: number } {
  const parsed = payloadSchema.safeParse(payload)
  if (!parsed.success) return { messages: [], skipped: 1 }

  const messages: IncomingMessage[] = []
  let skipped = 0
  for (const { value } of parsed.data.entry.flatMap((entry) => entry.changes)) {
    for (const item of value.messages ?? []) {
      const message = messageSchema.safeParse(item)
      if (!message.success) {
        skipped++ // one strange message must not lose the good ones next to it
        continue
      }
      const { id, from, timestamp, type, text } = message.data
      messages.push({
        whatsappId: id,
        fromPhone: from,
        fromName: value.contacts?.find((contact) => contact.wa_id === from)?.profile?.name ?? null,
        kind: type,
        // PostgreSQL text cannot hold the zero character.
        body: (text?.body ?? '').replaceAll('\u0000', ''),
        sentAt: new Date(Number(timestamp) * 1000),
      })
    }
  }
  return { messages, skipped }
}
