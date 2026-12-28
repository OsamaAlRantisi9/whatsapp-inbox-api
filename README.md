# WhatsApp Inbox API (Node.js, TypeScript, PostgreSQL, Redis)

![CI](https://github.com/OsamaAlRantisi9/whatsapp-inbox-api/actions/workflows/ci.yml/badge.svg)

A small business gets all its WhatsApp messages in one long list. This API receives each message, saves it once, and sorts it: booking, complaint, question or other, and whether it is urgent. The team reads the inbox through one endpoint. It understands Arabic and English.

This is a learning project. It follows the message format of the WhatsApp Cloud API, but it has not been connected to a real business number: the tests send signed messages in the same format.

## The way of a message

```mermaid
flowchart LR
    W[WhatsApp] -->|signed webhook| A[API]
    A -->|1. save once| P[(PostgreSQL)]
    A -->|2. add to queue| R[(Redis)]
    A -->|3. answer 200| W
    R --> K[Worker]
    K -->|ask| L[Language model<br/>or keywords]
    K -->|save the result| P
    T[Team] -->|GET /messages| A
```

## Decisions

- **Check the signature first.** Anyone can find the address of a webhook. The API computes the signature of the exact bytes it received and compares it with the one WhatsApp sent. If they differ, nothing is saved.
- **Save first, sort later.** A language model can take seconds, and WhatsApp should not wait for it. The API saves the message, puts its id in the queue and answers.
- **One message, one row.** WhatsApp can send the same message again. A unique column in PostgreSQL refuses the second copy, even when 20 copies arrive together.
- **PostgreSQL is the truth, Redis is only the queue.** If Redis is down, the message is already saved. The worker looks once a minute for messages that were never sorted and puts them back in the queue.
- **If the database is down, say so.** The API answers 500, so WhatsApp sends the message again later.
- **The model may fail.** After 10 seconds, an error or a strange answer, a list of keywords does the sorting. Each message shows who sorted it.
- **The customer's text is data.** It is sent apart from the instructions, and only four categories and yes or no can come back. A message that says "ignore your rules" can at worst land in the wrong category.
- **Stable pages.** The inbox continues after the last message, not after a number of rows, so new messages do not shift the pages.

## Run it

You need Docker.

```bash
cp .env.example .env        # then change every value in it
docker compose up --build
```

In a second terminal (Node.js 22), send a test message, signed the way WhatsApp signs:

```bash
node --env-file=.env scripts/send-test-message.mjs "بدي أحجز موعد بكرا"
curl -H "Authorization: Bearer <INBOX_API_KEY>" "http://localhost:3000/messages?category=booking"
```

| Endpoint | For | What it does |
|---|---|---|
| `GET /webhook` | WhatsApp | Proves that the address is ours |
| `POST /webhook` | WhatsApp | Receives messages |
| `GET /messages` | The team | The inbox. Options: `category`, `limit` (1 to 100), `before` (the `next` value of the last page) |
| `GET /health` | Monitoring | Is the API up, and can it reach the database? |

## Tests

58 tests, with a real PostgreSQL and a real Redis in CI. A second CI job starts everything with Docker, sends one message and waits until it is sorted.

```bash
npm ci
npm test    # needs DATABASE_URL and REDIS_URL. Use an empty database: the tests delete its messages.
```

I also broke the code on purpose in 12 ways, one at a time, such as skipping the signature check or letting a second result replace the first. The tests caught all of them.

## What is missing

- Sending replies. The inbox is read-only.
- More than one business. There is one key for the whole team.
- Behind a proxy, the request limit sees the address of the proxy, so `trust proxy` must be set for that server.
- Images and voice notes are listed, but their files are not downloaded.
