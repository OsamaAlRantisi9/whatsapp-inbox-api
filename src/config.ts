import { z } from 'zod'

const schema = z
  .object({
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    PORT: z.coerce.number().int().positive().default(3000),
    WHATSAPP_APP_SECRET: z.string().min(16),
    WHATSAPP_VERIFY_TOKEN: z.string().min(16),
    INBOX_API_KEY: z.string().min(16),
    LLM_API_URL: z.url().optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_MODEL: z.string().optional(),
  })
  .refine((c) => !c.LLM_API_URL || (c.LLM_API_KEY && c.LLM_MODEL), 'LLM_API_URL also needs LLM_API_KEY and LLM_MODEL')

export type Config = z.infer<typeof schema>

/** Stops the program at the start when a setting is missing, and names it. Never prints a value. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const filled = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''))
  const result = schema.safeParse(filled)
  if (result.success) return result.data
  throw new Error('Check the settings:\n' + result.error.issues.map((i) => `- ${i.path.join('.')} ${i.message}`).join('\n'))
}
