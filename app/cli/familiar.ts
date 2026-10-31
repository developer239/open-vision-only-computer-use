import { mkdirSync, openSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEY } from '../runtime/src/protocol'
import type { Action, Key } from '../runtime/src/protocol'

const PORT = Number(process.env.FAMILIAR_PORT ?? 47711)
const ENGINE_FILE = process.platform === 'win32' ? 'familiar.exe' : 'familiar'
const ENGINE = process.env.FAMILIAR_ENGINE ?? join(import.meta.dir, '../../build', ENGINE_FILE)
const MODEL = process.env.FAMILIAR_MODEL ?? 'claude-haiku-5-5'
const EFFORT = process.env.FAMILIAR_EFFORT ?? 'medium'
const DIRECTORY = join(tmpdir(), 'familiar')
const LOG_PATH = join(DIRECTORY, 'engine.log')
const START_TIMEOUT_MS = 15_000
const START_POLL_MS = 100

const HELP = `familiar: see and use this computer through the screen. Coordinates are screen points.

  familiar start [--allow-input]   start the engine (F12 stops it); once per session
  familiar stop
  familiar look [--grid] [x y w h] save the screen, or a region enlarged, and print its path and size
  familiar mark x y w h <label>    draw a labelled box on the screen, visible to the user and in look
  familiar clear                   remove all marks and text
  familiar say <text>              show text to the user on the screen
  familiar click [right|middle]    click the center of the newest mark, and remove the mark
  familiar type <text>             type text
  familiar press <key>             press a key: ${Object.keys(KEY).join(' ')}
  familiar ask <goal>              start an agent on a goal

To click something precisely:
  1. look --grid, read the target's position off the grid labels, which are in screen points
  2. mark a box around it, then look --grid at a region around the mark
  3. if the box is not on the target, clear and mark again until it is
  4. click
Marks show the user what you are doing, so label them with why.`

const call = async (name: string, args: unknown = {}): Promise<unknown> => {
  const response = await fetch(`http://127.0.0.1:${PORT}/${name}`, { method: 'POST', body: JSON.stringify(args) })
  const result = (await response.json()) as { error?: string }

  if (result.error) {
    throw new Error(result.error)
  }

  return result
}

const isRunning = async (): Promise<boolean> => {
  try {
    await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', body: 'null' })

    return true
  } catch {
    return false
  }
}

const waitUntilRunning = async (engine: Bun.Subprocess, deadline: number): Promise<boolean> => {
  if (await isRunning()) {
    return true
  }

  if (engine.exitCode !== null || Date.now() > deadline) {
    return false
  }

  await Bun.sleep(START_POLL_MS)

  return waitUntilRunning(engine, deadline)
}

const start = async (engineOptions: string[]): Promise<void> => {
  if (await isRunning()) {
    throw new Error('Familiar is already running')
  }

  mkdirSync(DIRECTORY, { recursive: true })

  const log = openSync(LOG_PATH, 'w')
  const engine = Bun.spawn(
    [ENGINE, ...engineOptions, '--', process.execPath, 'run', join(import.meta.dir, 'server.ts')],
    { stdio: ['ignore', log, log], detached: true }
  )
  engine.unref()

  if (!(await waitUntilRunning(engine, Date.now() + START_TIMEOUT_MS))) {
    throw new Error(`The engine did not start: ${readFileSync(LOG_PATH, 'utf8')}`)
  }
}

const look = async (args: string[]): Promise<unknown> => {
  const hasGrid = args.includes('--grid')
  const numbers = args.filter((arg) => arg !== '--grid').map(Number)
  const [x, y, width, height] = numbers

  if (numbers.length === 0) {
    return call('look', { hasGrid })
  }

  if (numbers.length !== 4 || numbers.some(Number.isNaN)) {
    throw new Error('look takes x y w h, or nothing for the whole screen')
  }

  return call('look', { hasGrid, region: { x, y, width, height } })
}

const mark = (args: string[]): Promise<unknown> => {
  const [x, y, width, height] = args.slice(0, 4).map(Number)
  const label = args.slice(4).join(' ')

  if ([x, y, width, height].some((value) => value === undefined || Number.isNaN(value)) || !label) {
    throw new Error('mark takes x y w h and a label')
  }

  return call('mark', { x, y, width, height, label })
}

const press = (name = ''): Promise<unknown> => {
  const key = (KEY as Record<string, Key>)[name.toUpperCase()]

  if (key === undefined) {
    throw new Error(`Unknown key '${name}'. Keys: ${Object.keys(KEY).join(' ')}`)
  }

  const actions: Action[] = [
    { type: 'key-down', key },
    { type: 'key-up', key },
  ]

  return call('act', { actions })
}

const ask = async (goal: string): Promise<void> => {
  const agent = Bun.spawn(
    [
      'claude',
      '-p',
      goal,
      '--model',
      MODEL,
      '--effort',
      EFFORT,
      '--append-system-prompt',
      `You can see and use this computer with the "bun run familiar" command, already started.\n\n${HELP}\n\nShow your answer to the user with say as well as replying.`,
      '--tools',
      'Bash,Read,WebSearch',
      '--allowedTools',
      'Bash(bun run familiar *) Read WebSearch',
      // The agent needs Familiar's instructions, not those of whoever runs it.
      '--setting-sources',
      '',
      '--strict-mcp-config',
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  )

  process.exitCode = await agent.exited
}

const COMMANDS: Record<string, (args: string[]) => Promise<unknown>> = {
  start,
  stop: () => call('stop'),
  look,
  mark,
  clear: () => call('clear'),
  say: (args) => call('say', { text: args.join(' ') }),
  click: ([button]) => call('click', { button }),
  type: (args) => call('act', { actions: [{ type: 'type-text', text: args.join(' ') }] }),
  press: ([name]) => press(name),
  ask: (args) => ask(args.join(' ')),
}

const [name = '', ...args] = process.argv.slice(2)

try {
  const result = await (COMMANDS[name]?.(args) ?? HELP)

  if (typeof result === 'string') {
    console.log(result)
  } else if (result !== undefined && Object.keys(result as object).length > 0) {
    console.log(JSON.stringify(result))
  }
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}
