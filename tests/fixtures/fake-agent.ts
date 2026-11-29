import { appendFileSync } from 'node:fs'

// Vision checks that the agent is signed in before it starts.
if (process.argv.slice(2).join(' ') === 'auth status') {
  process.exit(0)
}

const TURN_MS = Number(process.env.FAKE_AGENT_TURN_MS ?? 300)
const REPEATED_COMMANDS = Number(process.env.FAKE_AGENT_REPEATS ?? 0)
// Texts to show with computer-use say, separated by |, each returning before the next.
const SAYS = (process.env.FAKE_AGENT_SAYS ?? '').split('|').filter(Boolean)
const startedMs = Date.now()
const toolUse = { type: 'tool_use', name: 'Bash', input: { command: 'computer-use look' } }
const said: { text: string; returnedMs: number }[] = []

console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'fake thought' }] } }))

for (let repeat = 0; repeat < REPEATED_COMMANDS; repeat += 1) {
  console.log(JSON.stringify({ type: 'assistant', message: { content: [toolUse] } }))
}

// One after another, as an agent runs its commands.
const sayAll = async ([text, ...rest]: string[]): Promise<void> => {
  if (text === undefined) {
    return
  }

  await Bun.spawn([process.execPath, process.env.FAKE_AGENT_CLI ?? '', 'say', text]).exited
  said.push({ text, returnedMs: Date.now() })
  await sayAll(rest)
}

await sayAll(SAYS)

await Bun.sleep(TURN_MS)

appendFileSync(
  process.env.FAKE_AGENT_LOG ?? '',
  `${JSON.stringify({ args: process.argv.slice(2), startedMs, endedMs: Date.now(), said })}\n`
)
console.log(JSON.stringify({ type: 'result', result: 'fake reply', total_cost_usd: 0.001 }))
