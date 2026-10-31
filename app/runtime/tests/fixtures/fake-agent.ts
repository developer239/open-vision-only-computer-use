import { appendFileSync } from 'node:fs'

const TURN_MS = Number(process.env.FAKE_AGENT_TURN_MS ?? 300)
const REPEATED_COMMANDS = Number(process.env.FAKE_AGENT_REPEATS ?? 0)
const startedMs = Date.now()
const toolUse = { type: 'tool_use', name: 'Bash', input: { command: 'bun run familiar look' } }

console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'fake thought' }] } }))

for (let repeat = 0; repeat < REPEATED_COMMANDS; repeat += 1) {
  console.log(JSON.stringify({ type: 'assistant', message: { content: [toolUse] } }))
}

await Bun.sleep(TURN_MS)

appendFileSync(
  process.env.FAKE_AGENT_LOG ?? '',
  `${JSON.stringify({ args: process.argv.slice(2), startedMs, endedMs: Date.now() })}\n`
)
console.log(JSON.stringify({ type: 'result', result: 'fake reply', total_cost_usd: 0.001 }))
