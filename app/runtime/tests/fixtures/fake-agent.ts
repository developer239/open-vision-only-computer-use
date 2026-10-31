import { appendFileSync } from 'node:fs'

const TURN_MS = 300
const startedMs = Date.now()

await Bun.sleep(TURN_MS)

appendFileSync(
  process.env.FAKE_AGENT_LOG ?? '',
  `${JSON.stringify({ args: process.argv.slice(2), startedMs, endedMs: Date.now() })}\n`
)
console.log('fake reply')
