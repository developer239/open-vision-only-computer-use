import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type {
  Action,
  Command,
  DrawItem,
  IColor,
  ILookResult,
  IReadResult,
  IRegion,
  ITrackedMark,
} from '../runtime/src/protocol'
import { HELP } from './help'

// stdout carries the protocol, so a stray console.log would corrupt it.
console.log = console.error

const PORT = Number(process.env.FAMILIAR_PORT ?? 47711)
const DIRECTORY = join(tmpdir(), 'familiar')
const REPOSITORY = join(import.meta.dir, '../..')
const AGENT = (process.env.FAMILIAR_AGENT ?? 'claude').split(' ')
const MODEL = process.env.FAMILIAR_MODEL ?? 'claude-haiku-5-5'
const EFFORT = process.env.FAMILIAR_EFFORT ?? 'medium'
// FAMILIAR_NOTES names a file of standing notes for the agent. A named file that cannot be read stops the server instead of starting without its notes.
const NOTES = process.env.FAMILIAR_NOTES
  ? `\n\nNotes from the user, to follow when they apply:\n\n${readFileSync(resolve(REPOSITORY, process.env.FAMILIAR_NOTES), 'utf8')}`
  : ''
// A reflex waking on every tick must not turn into a cloud call on every tick.
const AGENT_PROMPT = `Familiar is already started.\n\n${HELP}\n\nShow your answer to the user with say as well as replying.${NOTES}`
const WAKE_COOLDOWN_MS = Number(process.env.FAMILIAR_WAKE_COOLDOWN_MS ?? 30_000)
const MAGENTA: IColor = { r: 255, g: 0, b: 255, a: 255 }
const WHITE: IColor = { r: 255, g: 255, b: 255, a: 255 }
const PANEL: IColor = { r: 0, g: 0, b: 0, a: 220 }
const TEXT_SCALE = 2
const LINE_HEIGHT = 18
const SAY_COLUMNS = 70
// Below the bar games tend to keep along the top of the screen.
const SAY_X = 40
const SAY_Y = 120
const TRAIL_MS = 6000
const MONITOR_INTERVAL_MS = 1000
const MS_PER_SECOND = 1000
const LOGGED_RESULT_CHARACTERS = 300
const AGENT_LOG = join(DIRECTORY, 'agent.log')
// Seeing the screen costs the whole machine a copy of every frame, so it stops when nobody looks.
const CAPTURE_IDLE_MS = Number(process.env.FAMILIAR_CAPTURE_IDLE_MS ?? 15_000)
const CAPTURE_CHECK_MS = 1000
const WHISPER = process.env.FAMILIAR_WHISPER ?? 'whisper-cli'
const WHISPER_MODEL = process.env.FAMILIAR_WHISPER_MODEL ?? join(REPOSITORY, 'models/ggml-base.en.bin')
const IS_SILENT = process.env.FAMILIAR_SILENT === '1'
const LISTENING_MS = 10_000
// Speech recognition writes this many ways, and people drop the greeting.
const WAKE_PHRASE = /^\W*(?:(?:hey|hi|okay|ok)\W+)?famil\w*\W*|\b(?:hey|hi|okay|ok)\W+famil\w*\W*/iu
const VOICE_MESSAGE = 'voice'
const FOLLOW_UP_MINIMUM_WORDS = 3
// Names that speech recognition would otherwise spell as whatever they sound like.
const HEARING_HINT = process.env.FAMILIAR_HEARING_HINT ?? 'Hey Familiar.'
const ACKNOWLEDGEMENT = 'Okay'
const STATUS_MESSAGE = 'status'
const STATUS_AFTER_MS = Number(process.env.FAMILIAR_STATUS_AFTER_MS ?? 15_000)
const STATUS_CHECK_MS = 1000
const STATUS_CHARACTERS = 110
const REPEATS_TO_SEEM_STUCK = 3
const VOICE_PROMPT =
  'The user said this out loud and is waiting to hear that you understood. Your very first action, before looking at anything, is say with one short sentence on what you understood and what you will do. Then, if it asks you to do something, do it with your commands and check that it worked. If it is a question, look at the screen if that helps and answer it. Keep the user with you: every few steps use say for one short sentence on what you are finding, and as soon as something does not work as expected, say what went wrong and what you will try next. If you have tried twice and are stuck, say so and ask. Finish with say and one or two short sentences on the result. Everything you say is spoken aloud, so use no formatting:'
const AGENT_MESSAGE_MS = 45_000
const AGENT_MESSAGES_KEPT = 3
// What the agent says, apart from what Familiar itself reports.
const GREY: IColor = { r: 175, g: 175, b: 175, a: 255 }
const RED: IColor = { r: 255, g: 60, b: 60, a: 255 }
const GREEN: IColor = { r: 0, g: 255, b: 120, a: 255 }

interface IMark extends IRegion {
  label: string
  isLost?: boolean
}

interface IMonitorValue {
  text: string
  // Where the text is, so the agent knows where to click. Absent until first read.
  box?: IRegion
  secondsOld: number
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

interface IMessage {
  text: string
  // A reflex owns its message until it changes it, so only the agent's expire.
  isFromAgent: boolean
}

interface IResponse {
  id: number
  error?: string
}

interface IReflexProcess {
  path: string
  recording: string
  process: Bun.Subprocess
}

const pending = new Map<number, (response: IResponse) => void>()
const marks = new Map<number, IMark>()
const reflexes = new Map<number, IReflexProcess>()
const wakes = new Map<string, number>()
const sessionId = crypto.randomUUID()
const asks: { prompt: string; isVoice?: boolean; resolve: (reply: string) => void; reject: (error: Error) => void }[] =
  []
const messages = new Map<string, IMessage>()
const written = new Map<number, { x: number; y: number; text: string }>()
const monitorRegions = new Map<string, IRegion>()
const monitorReads = new Map<string, { text: string; box: IRegion; readMs: number }>()
const trail: IMark[] = []
let nextAgentMessage = 1
let nextId = 1
let nextMark = 1
let nextWritten = 1
let nextReflex = 1
let looks = 0
let agentTurns = 0
let wakeTurns = 0
let lastWakeMs = 0
let agent: Bun.Subprocess | undefined
let hasSession = false
let isTurnActive = false
let isCapturing = true
let lastObservedMs = 0
let listeningUntilMs = 0
let speakers = 0
let speech: Promise<unknown> = Promise.resolve()
// Speech queued before the latest interruption is skipped when its turn comes.
let speechEpoch = 0
let speaking: ReturnType<typeof Bun.spawn> | undefined
let isVoiceTurn = false
let latestActivity = ''
let lastCommand = ''
let commandRepeats = 0
let lastHeardFromAgentMs = 0
let didSpeakThisTurn = false
let isTranscribing = false
let heardWhileBusy: string | undefined

// The engine answers in its own order: input in the order sent, observations whenever they finish.
const send = async <TResult>(command: Command): Promise<TResult> => {
  const id = nextId
  nextId += 1

  const response = new Promise<IResponse>((resolve) => pending.set(id, resolve))

  process.stdout.write(`${JSON.stringify({ ...command, id })}\n`)

  const { error, id: _, ...result } = await response
  if (error) {
    throw new Error(error)
  }

  return result as TResult
}

const wrap = (text: string): string[] => {
  const lines: string[] = []
  let line = ''

  for (const word of text.split(/\s+/u)) {
    if (line && line.length + word.length + 1 > SAY_COLUMNS) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }

  return [...lines, line]
}

const writtenItems = (): DrawItem[] =>
  [...written.values()].map(({ x, y, text }) => ({
    type: 'text',
    x,
    y,
    text,
    color: WHITE,
    scale: TEXT_SCALE,
    background: PANEL,
  }))

const markItems = (): DrawItem[] =>
  [...marks.values()].flatMap(({ x, y, width, height, label, isLost }): DrawItem[] => {
    const color = isLost ? RED : MAGENTA

    return [
      // A white ring keeps the mark visible on a magenta background.
      { type: 'rect', x: x - 1, y: y - 1, width: width + 2, height: height + 2, color: WHITE, isFilled: false },
      { type: 'rect', x, y, width, height, color, isFilled: false },
      // Below the box, where it covers nothing the box needs at any zoom.
      {
        type: 'text',
        x,
        y: y + height + 2,
        text: isLost ? `${label} (lost)` : label,
        color,
        scale: TEXT_SCALE,
        background: PANEL,
      },
    ]
  })

// Marks the agent is done with stay a moment, so the user can follow what it did.
const trailItems = (): DrawItem[] =>
  trail.flatMap(({ x, y, width, height, label }): DrawItem[] => [
    { type: 'rect', x, y, width, height, color: GREEN, isFilled: false },
    { type: 'text', x, y: y + height + 2, text: label, color: GREEN, scale: TEXT_SCALE, background: PANEL },
  ])

const sayItems = (): DrawItem[] =>
  [...messages.values()]
    .flatMap(({ text, isFromAgent }) => wrap(text).map((line) => ({ line, color: isFromAgent ? GREY : WHITE })))
    .map(({ line, color }, index) => ({
      type: 'text',
      x: SAY_X,
      y: SAY_Y + index * LINE_HEIGHT,
      text: line,
      color,
      scale: TEXT_SCALE,
      background: PANEL,
    }))

const show = (actions: Action[] = []): Promise<unknown> =>
  send({
    command: 'show',
    items: [...writtenItems(), ...markItems()],
    notes: [...trailItems(), ...sayItems()],
    actions,
  })

const leaveTrail = (mark: IMark): void => {
  trail.push(mark)
  setTimeout(() => {
    trail.splice(trail.indexOf(mark), 1)
    void show()
  }, TRAIL_MS)
}

const sayAsAgent = (text: string): void => {
  const key = `agent-${nextAgentMessage}`
  nextAgentMessage += 1

  messages.set(key, { text, isFromAgent: true })
  setTimeout(() => {
    if (messages.delete(key)) {
      void show()
    }
  }, AGENT_MESSAGE_MS)

  const agentKeys = [...messages].filter(([, { isFromAgent }]) => isFromAgent).map(([agentKey]) => agentKey)

  agentKeys.slice(0, -AGENT_MESSAGES_KEPT).forEach((oldKey) => messages.delete(oldKey))
}

const clearAgentMessages = (): void => {
  ;[...messages].filter(([, { isFromAgent }]) => isFromAgent).forEach(([key]) => messages.delete(key))
}

// Marks follow what they are on, for which the engine has to keep seeing the screen.
const followMarks = (): Promise<unknown> =>
  send({
    command: 'track',
    marks: [...marks].map(([id, { x, y, width, height, isLost = false }]) => ({ id, x, y, width, height, isLost })),
  })

const markStates = (): object[] =>
  [...marks].map(([id, { label, x, y, width, height, isLost = false }]) => ({
    id,
    label,
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    isLost,
  }))

const applyTracks = (tracks: ITrackedMark[]): void => {
  for (const { id, x, y, isLost } of tracks) {
    const mark = marks.get(id)

    if (mark) {
      marks.set(id, { ...mark, x, y, isLost })
    }
  }

  void show()
}

const switchCapture = (isOn: boolean): Promise<unknown> => {
  isCapturing = isOn

  return send({ command: 'capture', isOn })
}

// Resolves once a current frame is in.
const observe = async <TResult>(command: Command): Promise<TResult> => {
  lastObservedMs = Date.now()

  if (!isCapturing) {
    await switchCapture(true)
  }

  return send<TResult>(command)
}

const stopIdleCapture = (): void => {
  const isNeeded = isTurnActive || reflexes.size > 0 || monitorRegions.size > 0 || marks.size > 0

  if (isCapturing && !isNeeded && Date.now() - lastObservedMs > CAPTURE_IDLE_MS) {
    void switchCapture(false)
  }
}

const readMonitors = async (): Promise<void> => {
  if (monitorRegions.size > 0) {
    const { regions } = await observe<IReadResult>({ command: 'read', regions: Object.fromEntries(monitorRegions) })

    for (const [name, lines] of Object.entries(regions)) {
      const [first, ...rest] = lines

      // A failed read keeps the last value, whose age then shows that it is getting old.
      if (first && monitorRegions.has(name)) {
        const { text: _, ...box } = first

        monitorReads.set(name, {
          text: [first, ...rest].map(({ text }) => text).join(' '),
          box,
          readMs: Date.now(),
        })
      }
    }
  }

  setTimeout(() => void readMonitors().catch(console.error), MONITOR_INTERVAL_MS)
}

const monitorValues = (): Record<string, IMonitorValue> =>
  Object.fromEntries(
    [...monitorRegions.keys()].map((name): [string, IMonitorValue] => {
      const read = monitorReads.get(name)

      return [
        name,
        read
          ? { text: read.text, box: read.box, secondsOld: Math.round((Date.now() - read.readMs) / MS_PER_SECOND) }
          : { text: '', secondsOld: 0 },
      ]
    })
  )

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
      if (result.includes('"type":"image"')) {
        return '  [image]'
      }

      return `  ${result.slice(0, LOGGED_RESULT_CHARACTERS)}`
    }
    default:
      return undefined
  }
}

// The whole conversation stays readable with familiar log while the turn runs.
const logAgent = (text: string): void => {
  appendFileSync(AGENT_LOG, `${text}\n`)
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
  const isQuiet = isTurnActive && Date.now() - lastHeardFromAgentMs >= STATUS_AFTER_MS
  const prefix = commandRepeats >= REPEATS_TO_SEEM_STUCK ? 'May be stuck, repeating' : 'Still working'
  const text = isQuiet && latestActivity ? `${prefix}: ${latestActivity.slice(0, STATUS_CHARACTERS)}` : ''
  const shown = messages.get(STATUS_MESSAGE)?.text ?? ''

  if (text === shown) {
    return
  }

  if (text) {
    messages.set(STATUS_MESSAGE, { text, isFromAgent: false })
  } else {
    messages.delete(STATUS_MESSAGE)
  }

  void show()
}

const readAgentEvents = async (stdout: ReadableStream<Uint8Array>): Promise<string> => {
  let reply = ''
  let received = ''

  for await (const chunk of stdout) {
    received += new TextDecoder().decode(chunk)

    const lines = received.split('\n')
    received = lines.pop() ?? ''

    for (const line of lines.filter(Boolean)) {
      const event = JSON.parse(line) as IAgentEvent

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

const runAgentTurn = async (prompt: string): Promise<string> => {
  const session = hasSession ? ['--resume', sessionId] : ['--session-id', sessionId]
  agentTurns += 1
  latestActivity = ''
  lastCommand = ''
  commandRepeats = 0
  lastHeardFromAgentMs = Date.now()

  logAgent(`\n=== turn ${agentTurns}: ${prompt}`)

  agent = Bun.spawn(
    [
      ...AGENT,
      '-p',
      prompt,
      ...session,
      '--model',
      MODEL,
      '--effort',
      EFFORT,
      '--append-system-prompt',
      AGENT_PROMPT,
      '--tools',
      'Bash,Read,Write,Edit,WebSearch',
      '--allowedTools',
      'Bash(bun run familiar *) Read Write Edit WebSearch',
      // The agent needs Familiar's instructions, not those of whoever runs it.
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--output-format',
      'stream-json',
      '--verbose',
    ],
    { cwd: REPOSITORY, stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', windowsHide: true }
  )

  const reply = await readAgentEvents(agent.stdout as ReadableStream<Uint8Array>)
  const exitCode = await agent.exited
  agent = undefined

  if (exitCode !== 0) {
    throw new Error(`The agent exited with code ${exitCode}: ${reply}`)
  }

  hasSession = true

  return reply
}

// One turn at a time. Asks go first, and wakes that arrived meanwhile become one turn.
const pump = async (): Promise<void> => {
  if (isTurnActive) {
    return
  }

  const ask = asks.shift()
  const untilWakeMs = lastWakeMs + WAKE_COOLDOWN_MS - Date.now()

  if (!ask && wakes.size > 0 && untilWakeMs > 0) {
    setTimeout(() => void pump(), untilWakeMs)
    return
  }

  if (!ask && wakes.size === 0) {
    return
  }

  isTurnActive = true

  if (ask) {
    isVoiceTurn = ask.isVoice === true
    didSpeakThisTurn = false
    await runAgentTurn(ask.prompt).then(ask.resolve, ask.reject)
    isVoiceTurn = false
  } else {
    const events = [...wakes].map(([text, count]) => (count > 1 ? `${text} (${count} times)` : text))

    wakes.clear()
    wakeTurns += 1
    lastWakeMs = Date.now()
    // Nobody is waiting on a wake, and the next one deserves its chance.
    await runAgentTurn(
      `Your reflexes report:\n${events.join('\n')}\nMonitors: ${JSON.stringify(monitorValues())}`
    ).catch(console.error)
  }

  isTurnActive = false
  await pump()
}

const wake = (text: string): void => {
  wakes.set(text, (wakes.get(text) ?? 0) + 1)
  void pump()
}

// The source comes with the request, as the agent may be on another machine.
const stopListening = (): void => {
  listeningUntilMs = 0
  messages.delete(VOICE_MESSAGE)
}

const startListening = (durationMs = LISTENING_MS): Promise<unknown> => {
  listeningUntilMs = Date.now() + durationMs
  messages.set(VOICE_MESSAGE, { text: 'Listening...', isFromAgent: false })

  setTimeout(() => {
    if (Date.now() >= listeningUntilMs && messages.has(VOICE_MESSAGE)) {
      stopListening()
      void show()
    }
  }, durationMs)

  return show()
}

const speakNow = async (text: string, epoch: number): Promise<void> => {
  if (epoch !== speechEpoch) {
    return
  }

  const command =
    process.platform === 'win32'
      ? [
          'powershell',
          '-NoProfile',
          '-Command',
          'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak($env:FAMILIAR_SAY)',
        ]
      : ['say', text]

  speaking = Bun.spawn(command, {
    env: { ...process.env, FAMILIAR_SAY: text },
    stdin: 'ignore',
    stdout: 'ignore',
    windowsHide: true,
  })

  await speaking.exited
}

// One at a time and in order. What the microphone hears meanwhile is mostly the agent itself, so see actOnSpeech.
const speak = (text: string): void => {
  if (IS_SILENT) {
    return
  }

  const epoch = speechEpoch

  speakers += 1
  speech = speech
    .then(() => speakNow(text, epoch))
    .catch(console.error)
    .finally(() => {
      speakers -= 1
    })
}

// Cuts off what is being said and drops what was queued behind it.
const stopSpeaking = (): void => {
  speechEpoch += 1
  speaking?.kill()
}

const actOnSpeech = async (heard: string, isHeardWhileSpeaking: boolean): Promise<void> => {
  const wakePhrase = WAKE_PHRASE.exec(heard)
  const isListening = Date.now() < listeningUntilMs
  const goal = wakePhrase ? heard.slice(wakePhrase.index + wakePhrase[0].length).trim() : heard

  logAgent(`[heard] ${heard}`)

  // Over its own voice the microphone mostly hears the agent, so only the wake phrase counts as the user.
  if (isHeardWhileSpeaking && !wakePhrase) {
    return
  }

  if (wakePhrase) {
    stopSpeaking()
  }

  // Without the wake phrase, short fragments are far more often noise than a request.
  if (!wakePhrase && (!isListening || heard.split(/\s+/u).length < FOLLOW_UP_MINIMUM_WORDS)) {
    return
  }

  if (goal === '') {
    await startListening()
    return
  }

  stopListening()
  messages.set(VOICE_MESSAGE, { text: `Heard: ${goal}`, isFromAgent: false })
  speak(ACKNOWLEDGEMENT)
  await show()

  const reply = await new Promise<string>((resolve, reject) => {
    asks.push({ prompt: `${VOICE_PROMPT} ${goal}`, isVoice: true, resolve, reject })
    void pump()
  })

  // An agent that never used say would otherwise leave the user waiting in silence.
  if (!didSpeakThisTurn) {
    speak(reply)
  }
}

const transcribe = async (path: string): Promise<string> => {
  const whisper = Bun.spawn(
    [WHISPER, '-m', WHISPER_MODEL, '-f', path, '-nt', '-np', '-l', 'en', '--prompt', HEARING_HINT],
    {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
    }
  )
  const text = await new Response(whisper.stdout).text()

  await whisper.exited
  await unlink(path).catch(() => undefined)

  // Whisper writes sounds in brackets, such as [BLANK_AUDIO].
  return text.replaceAll(/\[[^\]]*\]|\([^)]*\)/gu, '').trim()
}

// Only the newest speech matters: a backlog would answer things said long ago.
const hear = async (path: string): Promise<void> => {
  if (isTranscribing) {
    heardWhileBusy = path
    return
  }

  isTranscribing = true

  const isHeardWhileSpeaking = speakers > 0
  const heard = await transcribe(path).catch((error: unknown) => {
    console.error(error)

    return ''
  })

  isTranscribing = false

  if (heard) {
    void actOnSpeech(heard, isHeardWhileSpeaking).catch(console.error)
  }

  const next = heardWhileBusy

  heardWhileBusy = undefined

  if (next) {
    await hear(next)
  }
}

const startReflex = async (name: string, source: string): Promise<{ id: number; recording: string }> => {
  const id = nextReflex
  nextReflex += 1

  const path = join(DIRECTORY, `reflex-${id}-${name}`)

  await Bun.write(path, source)

  const recording = join(DIRECTORY, `reflex-${id}.jsonl`)
  const log = join(DIRECTORY, `reflex-${id}.log`)
  const child = Bun.spawn(
    [process.execPath, 'run', join(import.meta.dir, 'reflex-runner.ts'), path, recording, String(id)],
    {
      stdin: 'ignore',
      stdout: Bun.file(log),
      stderr: Bun.file(log),
      windowsHide: true,
      onExit: (_, exitCode) => {
        // Stopping a reflex removes it first, so only a failure is still here.
        messages.delete(`reflex-${id}`)
        void show()

        if (reflexes.delete(id)) {
          wake(`Reflex ${id} (${path}) stopped by itself with code ${exitCode}. Its log is ${log}.`)
        }
      },
    }
  )

  reflexes.set(id, { path, recording, process: child })

  return { id, recording }
}

const stopEverything = (): void => {
  const running = [...reflexes.values()]

  reflexes.clear()
  running.forEach(({ process: child }) => child.kill())
  agent?.kill()
}

const handle = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  switch (name) {
    case 'look':
      looks += 1

      return observe<ILookResult>({
        command: 'look',
        path: join(DIRECTORY, `look-${looks}.png`),
        region: (args.region as IRegion | undefined) ?? null,
        hasGrid: args.hasGrid === true,
      })
    case 'read':
      return observe<IReadResult>({ command: 'read', regions: args.regions as Record<string, IRegion> })
    case 'mark': {
      const id = nextMark
      nextMark += 1

      marks.set(id, args as unknown as IMark)
      lastObservedMs = Date.now()

      if (!isCapturing) {
        await switchCapture(true)
      }

      await followMarks()
      await show()

      return { id }
    }
    case 'write': {
      const id = nextWritten
      nextWritten += 1

      written.set(id, args as unknown as { x: number; y: number; text: string })
      await show()

      return { id }
    }
    case 'erase':
      written.delete(args.id as number)

      return show()
    case 'clear':
      marks.forEach(leaveTrail)
      marks.clear()
      await followMarks()

      return show()
    case 'say': {
      const text = args.text as string

      if (args.reflex === undefined && text === '') {
        clearAgentMessages()
      } else if (args.reflex === undefined) {
        sayAsAgent(text)
        lastHeardFromAgentMs = Date.now()

        if (isVoiceTurn) {
          didSpeakThisTurn = true
          speak(text)
        }
      } else if (text === '') {
        messages.delete(`reflex-${args.reflex as string}`)
      } else {
        messages.set(`reflex-${args.reflex as string}`, { text, isFromAgent: false })
      }

      return show()
    }
    case 'click': {
      const mark = marks.get(args.id as number)
      if (!mark) {
        throw new Error(`No mark ${String(args.id)}: mark the target and check it with look first`)
      }

      if (mark.isLost) {
        throw new Error(`Mark ${String(args.id)} (${mark.label}) lost its object: look again and mark it anew`)
      }

      marks.delete(args.id as number)
      leaveTrail(mark)
      await followMarks()

      return show([
        { type: 'move-to', x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 },
        { type: 'click', button: (args.button as 'left' | 'right' | 'middle' | undefined) ?? 'left' },
      ])
    }
    case 'tap': {
      const { button, ...mark } = args as unknown as IMark & { button?: 'right' }

      leaveTrail(mark)

      return show([
        { type: 'move-to', x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 },
        { type: 'click', button: button ?? 'left' },
      ])
    }
    case 'act':
      return show(args.actions as Action[])
    case 'ask': {
      const reply = new Promise<string>((resolve, reject) => {
        asks.push({ prompt: args.goal as string, resolve, reject })
      })

      void pump()

      return { reply: await reply }
    }
    case 'monitor': {
      const { name: monitor, region } = args as { name: string; region?: IRegion }

      if (region) {
        monitorRegions.set(monitor, region)
      } else {
        monitorRegions.delete(monitor)
        monitorReads.delete(monitor)
      }

      return {}
    }
    case 'log': {
      const from = args.from as number
      const file = Bun.file(AGENT_LOG)
      const size = (await file.exists()) ? file.size : 0

      return {
        text: await file
          .slice(from, size)
          .text()
          .catch(() => ''),
        next: size,
      }
    }
    case 'wake':
      wake(args.text as string)

      return {}
    case 'reflex-start':
      return startReflex(args.name as string, args.source as string)
    case 'reflex-stop': {
      const reflex = reflexes.get(args.id as number)
      if (!reflex) {
        throw new Error(`No reflex ${String(args.id)}`)
      }

      reflexes.delete(args.id as number)
      reflex.process.kill()

      return {}
    }
    case 'status':
      return {
        reflexes: [...reflexes].map(([id, { path, recording }]) => ({ id, path, recording })),
        messages: [...messages.values()].map(({ text }) => text),
        agentTurns,
        wakeTurns,
        wakesWaiting: wakes.size,
        isTurnActive,
        isCapturing,
      }
    default:
      throw new Error(`Unknown command '${name}'`)
  }
}

mkdirSync(DIRECTORY, { recursive: true })
writeFileSync(AGENT_LOG, '')
void readMonitors().catch(console.error)
setInterval(stopIdleCapture, CAPTURE_CHECK_MS)
setInterval(showAgentStatus, STATUS_CHECK_MS)

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  // An agent turn takes as long as it takes.
  idleTimeout: 0,
  fetch: async (request) => {
    const name = new URL(request.url).pathname.slice(1)

    if (name === 'stop') {
      setTimeout(() => {
        stopEverything()
        process.exit(0)
      })

      return Response.json({})
    }

    if (name === 'image') {
      const { name: file } = (await request.json()) as { name: string }

      return new Response(Bun.file(join(DIRECTORY, basename(file))))
    }

    try {
      const result = (await handle(name, (await request.json()) as Record<string, unknown>)) as object

      // Every answer carries what is being watched, so an agent never spends a step asking.
      return Response.json({
        ...result,
        ...(monitorRegions.size > 0 ? { monitors: monitorValues() } : {}),
        ...(marks.size > 0 ? { marks: markStates() } : {}),
      })
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 400 })
    }
  },
})

const decoder = new TextDecoder()
let received = ''

for await (const chunk of Bun.stdin.stream()) {
  received += decoder.decode(chunk, { stream: true })

  const lines = received.split('\n')
  received = lines.pop() ?? ''

  for (const line of lines) {
    if (line.includes('"event":')) {
      const { event, path, tracks } = JSON.parse(line) as {
        event: string
        path?: string
        tracks?: ITrackedMark[]
      }

      if (tracks) {
        applyTracks(tracks)
      } else if (event === 'hotkey') {
        stopSpeaking()
        void startListening()
      } else if (path) {
        void hear(path)
      }

      continue
    }

    // Everything else is a snapshot, which nothing here needs yet.
    if (!line.includes('"id":')) {
      continue
    }

    const response = JSON.parse(line) as IResponse

    pending.get(response.id)?.(response)
    pending.delete(response.id)
  }
}

// The engine closed stdin: F12, or it is shutting down.
stopEverything()
process.exit(0)
