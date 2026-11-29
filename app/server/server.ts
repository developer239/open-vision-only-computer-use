import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  HOME,
  TEMP_DIRECTORY,
  TURN_HEADER,
  USER_CONFIG,
  childEnvironment,
  config,
  configTemplate,
} from '../shared/config'
import type { Action, ILookResult, IReadResult, IRegion } from '../shared/protocol'
import { AGENT_LOG, ask, isLive, liveTurn, noteSaid, startAgentStatus, stopAgent, turnStats, wake } from './agent'
import { receive } from './engine'
import {
  type IMark,
  addMark,
  applyTracks,
  clearAgentMessages,
  erase,
  followMarks,
  leaveTrail,
  markStates,
  marks,
  messageTexts,
  sayAsAgent,
  setMessage,
  show,
  write,
} from './overlay'
import { reflexes, startReflex, stopReflex, stopReflexes } from './reflexes'
import {
  capturing,
  keepCapturing,
  monitorRegions,
  monitorValues,
  observe,
  readMonitors,
  setMonitor,
  stopCaptureWhenIdle,
} from './screen'
import {
  alwaysListening,
  hear,
  onHotkey,
  onRecorded,
  setAlwaysListening,
  speak,
  speechGeneration,
  stopVoice,
  toggleAlwaysListening,
} from './voice'

type Args = Record<string, unknown>

// stdout carries the protocol, so a stray console.log would corrupt it.
console.log = console.error

const MS_PER_SECOND = 1000
let looks = 0

const click = (mark: IMark, button = 'left'): Promise<unknown> => {
  leaveTrail(mark)

  return show([
    { type: 'move-to', x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 },
    { type: 'click', button: button as 'left' | 'right' | 'middle' },
  ])
}

// What the agent says during a spoken turn waits until it has been heard, so the screen, the voice and the agent
// stay together instead of the agent running ahead of a growing queue of speech.
const say = async ({ text, reflex, turn }: Args): Promise<unknown> => {
  const content = text as string

  if (reflex !== undefined) {
    setMessage(`reflex-${reflex as string}`, content)
    return show()
  }

  if (!content) {
    clearAgentMessages()
    return show()
  }

  // Only a spoken turn speaks, and only while it has not been cut off.
  const id = Number(turn)
  const kind = liveTurn()?.kind
  const generation = speechGeneration()

  sayAsAgent(content)
  noteSaid()
  await show()

  if ((kind === 'voice' || kind === 'overheard') && isLive(id)) {
    await speak(content, generation)
  }

  return {}
}

const COMMANDS: Record<string, (args: Args) => Promise<unknown>> = {
  'look': ({ region, hasGrid }) => {
    looks += 1

    return observe<ILookResult>({
      command: 'look',
      path: join(TEMP_DIRECTORY, `look-${looks}.png`),
      region: (region as IRegion | undefined) ?? null,
      hasGrid: hasGrid === true,
    })
  },
  'read': ({ regions }) => observe<IReadResult>({ command: 'read', regions: regions as Record<string, IRegion> }),
  'mark': async (args) => {
    const id = addMark(args as unknown as IMark)

    await keepCapturing()
    await followMarks()
    await show()

    return { id }
  },
  'write': async ({ x, y, text }) => {
    const id = write(x as number, y as number, text as string)

    await show()

    return { id }
  },
  'erase': ({ id }) => {
    erase(id as number)

    return show()
  },
  'clear': async () => {
    marks.forEach(leaveTrail)
    marks.clear()
    await followMarks()

    return show()
  },
  say,
  'click': async ({ id, button }) => {
    const mark = marks.get(id as number)
    if (!mark) {
      throw new Error(`No mark ${String(id)}: mark the target and check it with look first`)
    }

    if (mark.isLost) {
      throw new Error(`Mark ${String(id)} (${mark.label}) lost its object: look again and mark it anew`)
    }

    marks.delete(id as number)
    await followMarks()

    return click(mark, button as string | undefined)
  },
  'tap': ({ button, ...mark }) => click(mark as unknown as IMark, button as string | undefined),
  'act': ({ actions }) => show(actions as Action[]),
  'ask': async ({ goal }) => ({ reply: await ask(goal as string) }),
  'listen': ({ isOn }) => setAlwaysListening(isOn as boolean),
  'monitor': ({ name, region }) => {
    setMonitor(name as string, region as IRegion | undefined)

    return Promise.resolve({})
  },
  'log': async ({ from }) => {
    const file = Bun.file(AGENT_LOG)
    const size = (await file.exists()) ? file.size : 0

    return { text: await file.slice(from as number, size).text(), next: size }
  },
  'wake': ({ text }) => {
    wake(text as string)

    return Promise.resolve({})
  },
  'reflex-start': ({ name, source }) => startReflex(name as string, source as string),
  'reflex-stop': ({ id }) => {
    stopReflex(id as number)

    return Promise.resolve({})
  },
  'status': () =>
    Promise.resolve({
      reflexes: [...reflexes].map(([id, { path, recording }]) => ({ id, path, recording })),
      messages: messageTexts(),
      ...turnStats(),
      isCapturing: capturing(),
      isAlwaysListening: alwaysListening(),
    }),
}

// Opens the Familiar folder, with a config.toml to edit in it.
const openSettings = (): void => {
  if (!existsSync(USER_CONFIG)) {
    writeFileSync(USER_CONFIG, configTemplate())
  }

  Bun.spawn([process.platform === 'win32' ? 'explorer' : 'open', HOME], { stdio: ['ignore', 'ignore', 'inherit'] })
}

const stopEverything = (): void => {
  stopReflexes()
  stopAgent()
  stopVoice()
}

// Every turn runs Claude Code, so Familiar refuses to start without it, instead of failing at the first request.
// claude auth status exits with 1 when nobody is signed in (https://code.claude.com/docs/en/cli-reference).
const checkAgent = (): void => {
  const [program] = config.agent.command
  let status: Bun.SyncSubprocess | undefined

  try {
    status = Bun.spawnSync([...config.agent.command, 'auth', 'status'], {
      cwd: HOME,
      env: childEnvironment(),
      stdout: 'ignore',
      stderr: 'ignore',
      windowsHide: true,
    })
  } catch {
    console.error(
      `Familiar needs Claude Code, and cannot find '${program}'. Install it from https://code.claude.com/docs/en/setup, then open Familiar again.`
    )
    process.exit(2)
  }

  if (status.exitCode !== 0) {
    console.error(`Claude Code is not signed in. Run '${program} auth login' in a terminal, then open Familiar again.`)
    process.exit(2)
  }
}

mkdirSync(TEMP_DIRECTORY, { recursive: true })
mkdirSync(HOME, { recursive: true })
checkAgent()
writeFileSync(AGENT_LOG, '')
void readMonitors().catch(console.error)
stopCaptureWhenIdle(
  config.timing.captureIdleSeconds * MS_PER_SECOND,
  () => liveTurn() !== undefined || reflexes.size > 0 || marks.size > 0
)
startAgentStatus()

if (config.hearing.alwaysListening) {
  void setAlwaysListening(true)
}

Bun.serve({
  hostname: '127.0.0.1',
  port: config.server.port,
  // An agent turn takes as long as it takes.
  idleTimeout: 0,
  fetch: async (request) => {
    const name = new URL(request.url).pathname.slice(1)
    const args = ((await request.json()) ?? {}) as Args
    const turn = request.headers.get(TURN_HEADER)

    // Checked after the last wait before acting, so a turn cut off meanwhile cannot slip through.
    if (turn !== null && !isLive(Number(turn))) {
      return Response.json({ error: 'This turn was cut off by a newer request from the user' }, { status: 400 })
    }

    if (name === 'stop') {
      setTimeout(() => {
        stopEverything()
        process.exit(0)
      })

      return Response.json({})
    }

    if (name === 'image') {
      return new Response(Bun.file(join(TEMP_DIRECTORY, basename(args.name as string))))
    }

    const command = COMMANDS[name]

    if (!command) {
      return Response.json({ error: `Unknown command '${name}'` }, { status: 400 })
    }

    try {
      const result = (await command({ ...args, turn: turn ?? undefined })) as object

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

await receive((event) => {
  switch (event.event) {
    case 'tracks':
      applyTracks(event.tracks)
      break
    case 'hotkey':
      onHotkey(event.key, event.isDown)
      break
    case 'speech':
      void hear(event.path)
      break
    case 'recorded':
      void onRecorded(event.path)
      break
    case 'menu':
      if (event.item === 'settings') {
        openSettings()
      } else {
        void toggleAlwaysListening()
      }
      break
  }
})

// The engine closed stdin: F12, or it is shutting down.
stopEverything()
process.exit(0)
