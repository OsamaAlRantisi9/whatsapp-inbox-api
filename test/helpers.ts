import { createHmac } from 'node:crypto'

export const secret = 'test-app-secret-0001'

export const sign = (body: string | Buffer, key = secret) => 'sha256=' + createHmac('sha256', key).update(body).digest('hex')

/** A delivery in the shape WhatsApp sends. */
export function delivery(...items: { id: string; body?: string; at?: number; from?: string; type?: string }[]) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: '100' },
              contacts: [{ wa_id: '962790000001', profile: { name: 'Lina' } }],
              messages: items.map(({ id, body = 'hello', at = 1798500000, from = '962790000001', type = 'text' }) => ({
                id,
                from,
                timestamp: String(at),
                type,
                ...(type === 'text' ? { text: { body } } : { [type]: { id: 'media' } }),
              })),
            },
          },
        ],
      },
    ],
  }
}
