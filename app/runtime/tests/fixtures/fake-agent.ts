import { appendFileSync } from 'node:fs'

const TURN_MS = 300
const startedMs = Date.now()

await Bun.sleep(TURN_MS)

appendFileSync(
  process.env.FAKE_AGENT_LOG ?? '',
  `${JSON.stringify({ args: process.argv.slice(2), startedMs, endedMs: Date.now() })}\n`
)
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'fake thought' }] } }))
console.log(JSON.stringify({ type: 'result', result: 'fake reply', total_cost_usd: 0.001 }))
