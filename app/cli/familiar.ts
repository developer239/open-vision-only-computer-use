import { mkdirSync, openSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { type ISeen, loadReflex } from '../reflex/reflex'
import { BIN_DIRECTORY, SELF, TEMP_DIRECTORY as DIRECTORY, config } from '../shared/config'
import { type Action, type ILookResult, KEY } from '../shared/protocol'
import { HELP } from './help'

const PORT = config.server.port
const ENGINE = join(BIN_DIRECTORY, process.platform === 'win32' ? 'familiar-engine.exe' : 'familiar-engine')
const LOG_PATH = join(DIRECTORY, 'engine.log')
const START_TIMEOUT_MS = 15_000
const STATE_POLL_MS = 100
const REGION_NUMBERS = 4
const MS_PER_SECOND = 1000
const LOG_POLL_MS = 300

const call = async (name: string, args: unknown = {}): Promise<unknown> => {
  // An agent turn takes as long as it takes.
  const response = await fetch(`http://127.0.0.1:${PORT}/${name}`, {
    method: 'POST',
    body: JSON.stringify(args),
    timeout: false,
  })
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

  await Bun.sleep(STATE_POLL_MS)

  return waitUntilRunning(engine, deadline)
}

const start = async (engineOptions: string[]): Promise<void> => {
  if (await isRunning()) {
    throw new Error('Familiar is already running')
  }

  mkdirSync(DIRECTORY, { recursive: true })

  const log = openSync(LOG_PATH, 'w')
  const engine = Bun.spawn([ENGINE, ...engineOptions, '--', ...SELF, 'serve'], {
    stdio: ['ignore', log, log],
    detached: true,
    windowsHide: true,
  })
  engine.unref()

  if (!(await waitUntilRunning(engine, Date.now() + START_TIMEOUT_MS))) {
    throw new Error(`The engine did not start: ${readFileSync(LOG_PATH, 'utf8')}`)
  }
}

// Returns once the server has let go of its port, so a start right after it cannot reach the old one.
const waitUntilStopped = async (): Promise<void> => {
  if (await isRunning()) {
    await Bun.sleep(STATE_POLL_MS)
    await waitUntilStopped()
  }
}

const stop = async (): Promise<void> => {
  await call('stop')
  await waitUntilStopped()
}

// The server may be on another machine, through a tunnel, and the agent reads a local file.
const fetchLook = async (result: unknown): Promise<unknown> => {
  const look = result as ILookResult
  const name = look.path.split(/[\\/]/u).at(-1) ?? ''
  const path = join(DIRECTORY, name)

  if (path === look.path) {
    return look
  }

  const image = await fetch(`http://127.0.0.1:${PORT}/image`, { method: 'POST', body: JSON.stringify({ name }) })

  await Bun.write(path, image)

  return { ...look, path }
}

const look = async (args: string[]): Promise<unknown> => {
  const hasGrid = args.includes('--grid')
  const numbers = args.filter((arg) => arg !== '--grid').map(Number)
  const [x, y, width, height] = numbers

  if (numbers.length === 0) {
    return fetchLook(await call('look', { hasGrid }))
  }

  if (numbers.length !== 4 || numbers.some(Number.isNaN)) {
    throw new Error('look takes x y w h, or nothing for the whole screen')
  }

  return fetchLook(await call('look', { hasGrid, region: { x, y, width, height } }))
}

const mark = (args: string[]): Promise<unknown> => {
  const [x, y, width, height] = args.slice(0, 4).map(Number)
  const label = args.slice(4).join(' ')

  if ([x, y, width, height].some((value) => value === undefined || Number.isNaN(value)) || !label) {
    throw new Error('mark takes x y w h and a label')
  }

  return call('mark', { x, y, width, height, label })
}

const press = (combination = '', repeat = '1'): Promise<unknown> => {
  const count = Number(repeat)

  if (!Number.isInteger(count) || count < 1) {
    throw new Error(
      'press takes a key or combination and, optionally, how many times to press it: a whole number from 1'
    )
  }

  const keys = combination.split('+').map((name) => {
    const key = KEY[name.toUpperCase()]

    if (key === undefined) {
      throw new Error(`Unknown key '${name}'. Keys: ${Object.keys(KEY).join(' ')}`)
    }

    return key
  })
  const once: Action[] = [
    ...keys.map((key): Action => ({ type: 'key-down', key })),
    ...keys.toReversed().map((key): Action => ({ type: 'key-up', key })),
  ]
  const actions = Array.from({ length: count }, () => once).flat()

  return call('act', { actions })
}

const ask = async (goal: string): Promise<string> => {
  const { reply } = (await call('ask', { goal })) as { reply: string }

  return reply
}

const read = (args: string[]): Promise<unknown> => {
  const [x, y, width, height] = args.map(Number)

  if (args.length !== REGION_NUMBERS || args.some((arg) => Number.isNaN(Number(arg)))) {
    throw new Error('read takes x y w h')
  }

  return call('read', { regions: { region: { x, y, width, height } } })
}

const monitor = ([name, ...numbers]: string[]): Promise<unknown> => {
  if (name && numbers[0] === 'stop') {
    return call('monitor', { name })
  }

  const [x, y, width, height] = numbers.map(Number)

  if (!name || numbers.length !== REGION_NUMBERS || numbers.some((number) => Number.isNaN(Number(number)))) {
    throw new Error('monitor takes a name and x y w h, or a name and stop')
  }

  return call('monitor', { name, region: { x, y, width, height } })
}

const tap = (args: string[]): Promise<unknown> => {
  const isRight = args[0] === '--right'
  const rest = isRight ? args.slice(1) : args
  const [x, y, width, height] = rest.slice(0, REGION_NUMBERS).map(Number)
  const label = rest.slice(REGION_NUMBERS).join(' ')

  if ([x, y, width, height].some((value) => value === undefined || Number.isNaN(value)) || !label) {
    throw new Error('tap takes x y w h and a label, optionally after --right')
  }

  return call('tap', { x, y, width, height, label, ...(isRight ? { button: 'right' } : {}) })
}

// Runs until the engine stops or the user does.
const followLog = async (): Promise<void> => {
  const follow = (from: number): void => {
    void call('log', { from }).then(
      (result) => {
        const { text, next } = result as { text: string; next: number }

        process.stdout.write(text)
        setTimeout(() => follow(next), LOG_POLL_MS)
      },
      () => process.exit(0)
    )
  }

  follow(0)
  await new Promise(() => undefined)
}

const write = ([x, y, ...words]: string[]): Promise<unknown> => {
  if (Number.isNaN(Number(x)) || Number.isNaN(Number(y)) || words.length === 0) {
    throw new Error('write takes x y and the text')
  }

  return call('write', { x: Number(x), y: Number(y), text: words.join(' ') })
}

const click = ([id, button]: string[]): Promise<unknown> => {
  if (id === undefined || Number.isNaN(Number(id))) {
    throw new Error('click takes the id printed by mark')
  }

  return call('click', { id: Number(id), button })
}

const reflex = ([action, target]: string[]): Promise<unknown> => {
  if (action === 'start' && target) {
    return call('reflex-start', { source: readFileSync(target, 'utf8'), name: basename(target) })
  }

  if (action === 'stop' && target) {
    return call('reflex-stop', { id: Number(target) })
  }

  throw new Error('reflex takes start <file> or stop <id>')
}

const replay = async ([file, recording]: string[]): Promise<string> => {
  if (!file || !recording) {
    throw new Error('replay takes a reflex file and a recording')
  }

  const loaded = await loadReflex(resolve(file))
  const seenLines = readFileSync(recording, 'utf8').trim().split('\n')
  let state = loaded.initialState

  return seenLines
    .flatMap((line): string[] => {
      const seen = JSON.parse(line) as ISeen
      const result = loaded.tick(seen, state)
      ;({ state } = result)

      return [
        ...(result.say === undefined ? [] : [`${seen.captureTimeNs} say ${result.say}`]),
        ...(result.wake === undefined ? [] : [`${seen.captureTimeNs} wake ${result.wake}`]),
      ]
    })
    .join('\n')
}

const listen = ([state]: string[]): Promise<unknown> => {
  if (state !== 'on' && state !== 'off') {
    throw new Error('listen takes on or off')
  }

  return call('listen', { isOn: state === 'on' })
}

const COMMANDS: Record<string, (args: string[]) => Promise<unknown>> = {
  start,
  'stop': () => call('stop'),
  look,
  mark,
  'clear': () => call('clear'),
  write,
  'erase': ([id]) => call('erase', { id: Number(id) }),
  'say': (args) => call('say', { text: args.join(' ') }),
  click,
  tap,
  read,
  'status': () => call('status'),
  'log': followLog,
  'wait': async ([seconds]) => {
    await Bun.sleep(Number(seconds) * MS_PER_SECOND)
  },
  monitor,
  reflex,
  replay,
  'type': (args) => call('act', { actions: [{ type: 'type-text', text: args.join(' ') }] }),
  'press': ([name, repeat]) => press(name, repeat),
  'ask': (args) => ask(args.join(' ')),
  listen,
  // Started by Familiar itself: the engine's child process, and each reflex.
  'serve': () => import('../server/server'),
  'reflex-run': async (args) => (await import('../reflex/runner')).runReflex(args),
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
