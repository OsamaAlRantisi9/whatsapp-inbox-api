// Sends one signed message, the way WhatsApp does. Usage:
//   node --env-file=.env scripts/send-test-message.mjs "بدي أحجز موعد"
import { createHmac, randomUUID } from 'node:crypto'

const text = process.argv[2] ?? 'بدي أحجز موعد بكرا'
const body = JSON.stringify({
  entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '962790000001', profile: { name: 'Lina' } }],
    messages: [{ id: `test.${randomUUID()}`, from: '962790000001', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
  } }] }],
})
const signature = 'sha256=' + createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(body).digest('hex')
const response = await fetch(process.env.API_URL ?? 'http://localhost:3000/webhook', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
  body,
})
console.log(response.status, await response.text())
process.exit(response.ok ? 0 : 1)
