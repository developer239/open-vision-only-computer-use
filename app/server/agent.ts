import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { HELP } from '../cli/help'
import { childEnvironment, HOME, TEMP_DIRECTORY, config, readPersonality } from '../shared/config'
import { messageText, setMessage, show } from './overlay'
import { monitorValues } from './screen'

// Where a turn came from, which decides whether its say is spoken and what the agent is told.
export type TurnKind = 'ask' | 'voice' | 'overheard' | 'wake'

interface ITurn {
  kind: TurnKind
  prompt: string
  resolve: (reply: string) => void
  reject: (error: Error) => void
}

interface IAgentBlock {
  type: string
  text?: string
  thinking?: string
  name?: string
  input?: { command?: string }
  content?: unknown
}

interface IAgentEvent {
  type: string
  result?: string
  total_cost_usd?: number
  message?: { content?: IAgentBlock[] }
}

export const AGENT_LOG = join(TEMP_DIRECTORY, 'agent.log')
// Claude Code's Bash tool needs Git Bash on Windows, which most people do not have, and its PowerShell tool needs
// nothing (https://code.claude.com/docs/en/setup).
const SHELL_TOOLS = process.platform === 'win32' ? ['Bash', 'PowerShell'] : ['Bash']
const FILE_TOOLS = ['Read', 'Write', 'Edit', 'WebSearch']

// A turn the user cut off, which is not a failure to report.
export class TurnInterrupted extends Error {
  constructor() {
    super('Interrupted by a new request from the user')
  }
}

const MS_PER_SECOND = 1000
const LOGGED_RESULT_CHARACTERS = 300
const STATUS_MESSAGE = 'status'
const STATUS_CHECK_MS = 1000
const STATUS_CHARACTERS = 110
const REPEATS_TO_SEEM_STUCK = 3
const SYSTEM_PROMPT = `${readPersonality()}\n\n# Your commands\n\nVision is already started.\n\n${HELP}`

const sessionId = crypto.randomUUID()
const asks: ITurn[] = []
// Spoken requests not started yet. They become one turn, in the order they were said, as each cut off the one before.
let spoken: { goals: string[]; resolve: (reply: string) => void; reject: (error: Error) => void } | undefined
let wasInterrupted = false
const wakes = new Map<string, number>()
const overheard: string[] = []
let current: (ITurn & { id: number; process?: Bun.Subprocess; isInterrupted?: boolean }) | undefined
let nextTurn = 1
// While the user is about to speak, no turn starts, so nothing acts or talks over them.
let isHeld = false
let hasSession = false
let lastWakeMs = 0
let agentTurns = 0
let wakeTurns = 0
let latestActivity = ''
let lastCommand = ''
let commandRepeats = 0
let lastHeardFromAgentMs = 0
let didSayThisTurn = false

// The turn that is running and has not been cut off, if any.
export const liveTurn = (): { id: number; kind: TurnKind } | undefined =>
  current && !current.isInterrupted ? { id: current.id, kind: current.kind } : undefined

export const isLive = (id: number): boolean => liveTurn()?.id === id

export const turnStats = (): object => ({
  agentTurns,
  wakeTurns,
  wakesWaiting: wakes.size,
  isTurnActive: current !== undefined,
})

// The whole conversation stays readable with computer-use log while the turn runs.
export const logAgent = (text: string): void => {
  appendFileSync(AGENT_LOG, `${text}\n`)
}

export const noteSaid = (): void => {
  didSayThisTurn = true
  lastHeardFromAgentMs = Date.now()
}

const describeBlock = (block: IAgentBlock): string | undefined => {
  switch (block.type) {
    case 'text':
      return block.text
    case 'thinking':
      return block.thinking ? `(thinking) ${block.thinking}` : undefined
    case 'tool_use':
      return `> ${block.name} ${block.input?.command ?? JSON.stringify(block.input)}`
    case 'tool_result': {
      const result = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '')

      // A screenshot is a wall of base64 that nobody can read.
      return result.includes('"type":"image"') ? '  [image]' : `  ${result.slice(0, LOGGED_RESULT_CHARACTERS)}`
    }
    default:
      return undefined
  }
}

const noteActivity = (block: IAgentBlock, description: string | undefined): void => {
  if (block.type === 'tool_use') {
    commandRepeats = description === lastCommand ? commandRepeats + 1 : 1
    lastCommand = description ?? ''
  }

  if (description && block.type !== 'tool_result') {
    latestActivity = description
  }
}

// A running turn cannot be asked anything, so this shows what it is doing when it goes quiet.
const showAgentStatus = (): void => {
  const isQuiet =
    current !== undefined && Date.now() - lastHeardFromAgentMs >= config.timing.statusAfterSeconds * MS_PER_SECOND
  const prefix = commandRepeats >= REPEATS_TO_SEEM_STUCK ? 'May be stuck, repeating' : 'Still working'
  const text = isQuiet && latestActivity ? `${prefix}: ${latestActivity.slice(0, STATUS_CHARACTERS)}` : ''

  if (text !== messageText(STATUS_MESSAGE)) {
    setMessage(STATUS_MESSAGE, text)
    void show()
  }
}

const readAgentEvents = async (stdout: ReadableStream<Uint8Array>): Promise<string> => {
  const decoder = new TextDecoder()
  let reply = ''
  let received = ''

  for await (const chunk of stdout) {
    received += decoder.decode(chunk, { stream: true })

    const lines = received.split('\n')
    received = lines.pop() ?? ''

    for (const line of lines.filter(Boolean)) {
      const event = JSON.parse(line) as IAgentEvent

      // Claude Code has created the session, so even an interrupted turn leaves one to resume.
      hasSession = true

      if (event.type === 'result') {
        reply = event.result ?? ''
        logAgent(`[turn finished${event.total_cost_usd === undefined ? '' : `, $${event.total_cost_usd.toFixed(4)}`}]`)
      }

      event.message?.content?.forEach((block) => {
        const description = describeBlock(block)

        if (description) {
          logAgent(description)
        }

        noteActivity(block, description)
      })
    }
  }

  return reply
}

const runTurn = async (turn: ITurn): Promise<string> => {
  const { command, model, effort } = config.agent

  agentTurns += 1
  latestActivity = ''
  lastCommand = ''
  commandRepeats = 0
  didSayThisTurn = false
  lastHeardFromAgentMs = Date.now()
  logAgent(`\n=== turn ${agentTurns}: ${turn.prompt}`)

  const child = Bun.spawn(
    [
      ...command,
      '-p',
      turn.prompt,
      ...(hasSession ? ['--resume', sessionId] : ['--session-id', sessionId]),
      '--model',
      model,
      '--effort',
      effort,
      '--append-system-prompt',
      SYSTEM_PROMPT,
      '--tools',
      [...SHELL_TOOLS, ...FILE_TOOLS].join(','),
      '--allowedTools',
      [...SHELL_TOOLS.map((tool) => `${tool}(computer-use *)`), ...FILE_TOOLS].join(' '),
      // The agent needs Vision's instructions and tools, not the settings or MCP servers of whoever runs it.
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--output-format',
      'stream-json',
      '--verbose',
    ],
    // The commands the agent runs carry its turn, so a turn that was cut off can no longer act or speak.
    {
      cwd: HOME,
      env: { ...childEnvironment(), COMPUTER_USE_TURN: String(current?.id) },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
      windowsHide: true,
    }
  )

  if (current) {
    current.process = child
  }

  const reply = await readAgentEvents(child.stdout)
  const exitCode = await child.exited

  if (current?.isInterrupted) {
    throw new TurnInterrupted()
  }

  if (exitCode !== 0) {
    throw new Error(`The agent exited with code ${exitCode}: ${reply}`)
  }

  return reply
}

const takeWakeTurn = (): ITurn => {
  const events = [...wakes].map(([text, count]) => (count > 1 ? `${text} (${count} times)` : text))

  wakes.clear()
  wakeTurns += 1
  lastWakeMs = Date.now()

  // Nobody waits on a wake, and the next one deserves its chance.
  return {
    kind: 'wake',
    prompt: `Your reflexes report:\n${events.join('\n')}\nMonitors: ${JSON.stringify(monitorValues())}`,
    resolve: () => undefined,
    reject: console.error,
  }
}

const takeSpokenTurn = (): ITurn | undefined => {
  if (!spoken) {
    return undefined
  }

  const { goals, resolve, reject } = spoken
  const prompt = `${wasInterrupted ? 'You were interrupted. ' : ''}The user said to you: ${goals.join('\n')}`

  spoken = undefined
  wasInterrupted = false

  // What to say aloud at the end: the reply, unless the agent already spoke.
  return { kind: 'voice', prompt, resolve: (reply) => resolve(didSayThisTurn ? '' : reply), reject }
}

const takeOverheardTurn = (): ITurn => ({
  kind: 'overheard',
  prompt: `Heard nearby, maybe not meant for you:\n${overheard.splice(0).join('\n')}`,
  resolve: () => undefined,
  reject: console.error,
})

// One turn at a time: spoken requests, then typed ones, then what was overheard meanwhile, then wakes.
const pump = async (): Promise<void> => {
  if (current || isHeld) {
    return
  }

  const untilWakeMs = lastWakeMs + config.timing.wakeCooldownSeconds * MS_PER_SECOND - Date.now()
  const isWakeDue = wakes.size > 0 && untilWakeMs <= 0
  const next = takeSpokenTurn() ?? asks.shift() ?? (overheard.length > 0 ? takeOverheardTurn() : undefined)

  if (!next && wakes.size > 0 && !isWakeDue) {
    setTimeout(() => void pump(), untilWakeMs)
    return
  }

  const turn = next ?? (isWakeDue ? takeWakeTurn() : undefined)

  if (!turn) {
    return
  }

  current = { ...turn, id: nextTurn }
  nextTurn += 1

  await runTurn(current).then(current.resolve, current.reject)
  current = undefined
  await pump()
}

export const ask = (goal: string): Promise<string> =>
  new Promise((resolve, reject) => {
    asks.push({ kind: 'ask', prompt: goal, resolve, reject })
    void pump()
  })

// The user speaking to Vision cuts off whatever it is doing, as a person would expect.
export const interrupt = (): void => {
  if (current && !current.isInterrupted) {
    current.isInterrupted = true
    current.process?.kill()
    wasInterrupted = true
  }
}

// Cuts off the running turn and starts none until the user's request arrives or release is called.
export const hold = (): void => {
  interrupt()
  isHeld = true
}

export const release = (): void => {
  isHeld = false
  void pump()
}

// Resolves with what to say aloud once the turn ends; a request that a later one joined resolves with nothing.
export const request = (goal: string): Promise<string> => {
  interrupt()
  isHeld = false
  spoken?.resolve('')

  const reply = new Promise<string>((resolve, reject) => {
    spoken = { goals: [...(spoken?.goals ?? []), goal], resolve, reject }
  })

  void pump()

  return reply
}

export const overhear = (text: string): void => {
  overheard.push(text)
  void pump()
}

export const wake = (text: string): void => {
  wakes.set(text, (wakes.get(text) ?? 0) + 1)
  void pump()
}

export const stopAgent = (): void => {
  current?.process?.kill()
}

export const startAgentStatus = (): void => {
  setInterval(showAgentStatus, STATUS_CHECK_MS)
}
