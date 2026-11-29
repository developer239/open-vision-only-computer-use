import { appendFileSync } from 'node:fs'

// Speaks for FAKE_VOICE_MS and records when each text started and ended.
const text = await new Response(Bun.stdin.stream()).text()
const startedMs = Date.now()

await Bun.sleep(Number(process.env.FAKE_VOICE_MS ?? 0))
appendFileSync(process.env.FAKE_VOICE_LOG ?? '', `${JSON.stringify({ text, startedMs, endedMs: Date.now() })}\n`)
