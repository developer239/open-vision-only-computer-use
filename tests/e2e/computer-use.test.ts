import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type IReadResult, KEY } from '../../app/shared/protocol'

const CLI = join(import.meta.dir, '../../app/cli/computer-use.ts')
const FIXTURES = join(import.meta.dir, '../fixtures')
const FRAME = join(FIXTURES, 'ets2-night.bmp')
const TEXT_FRAME = join(FIXTURES, 'text.bmp')
const SPEECH = join(FIXTURES, 'speech.wav')
const FRAME_WIDTH = 960
const FRAME_HEIGHT = 620
const IMAGE_LONG_EDGE = 1568
const BYTES_PER_PIXEL = 4
const OVERLAY_POLL_MS = 50
const AGENT_LOG_NAME = 'agent.jsonl'
const AGENT_TURN_TIMEOUT_MS = 15_000
const POLL_MS = 50
const BMP_HEADER_BYTES = 54
const BMP_INFO_BYTES = 40
const TEST_FRAME_SIZE = 200
const OBJECT_SIZE = 24
const OBJECT_AT = { x: 40, y: 40 }
const OBJECT_MOVED_TO = { x: 75, y: 60 }
const TRACKING_TEST_TIMEOUT_MS = 20_000
const OCR_TEST_TIMEOUT_MS = 20_000
const VOICE_TEST_TIMEOUT_MS = 20_000
const WAV_HEADER_BYTES = 44
const WAV_BYTES_PER_SECOND = 32_000
// Long enough for the speech detector to end one utterance before the next starts.
const SILENCE_SECONDS = 2
// Every test runs Vision on its own port and folder, silent unless a test gives it a voice, with the fake agent,
// as CI has no Claude Code.
const FAKE_AGENT = [process.execPath, 'run', join(FIXTURES, 'fake-agent.ts')]
const BASE_CONFIG = { server: { port: 47712 }, speaking: { enabled: false }, agent: { command: FAKE_AGENT } }
let env: Record<string, string | undefined> = {}
let config: Record<string, Record<string, unknown>> = {}

interface IMarkState {
  id: number
  label: string
  x: number
  y: number
  isLost: boolean
}

interface IAgentTurn {
  args: string[]
  startedMs: number
  endedMs: number
  said: { text: string; returnedMs: number }[]
}

interface IResult {
  exitCode: number
  stdout: string
  stderr: string
}

const computerUse = async (...args: string[]): Promise<IResult> => {
  const child = Bun.spawn([process.execPath, CLI, ...args], { env, stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])

  return { exitCode: await child.exited, stdout, stderr }
}

// Adds settings to this test's config.toml; plain JSON values are valid TOML for these.
const configure = async (sections: Record<string, Record<string, unknown>>): Promise<void> => {
  for (const [name, values] of Object.entries(sections)) {
    config[name] = { ...config[name], ...values }
  }

  const toml = Object.entries(config).map(
    ([name, values]) =>
      `[${name}]\n${Object.entries(values)
        .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
        .join('\n')}`
  )

  await writeFile(join(env.COMPUTER_USE_HOME ?? '', 'config.toml'), toml.join('\n\n'))
}

const startOnSavedFrame = async (frame = FRAME): Promise<{ actionsPath: string; overlayPath: string }> => {
  const directory = await mkdtemp(join(tmpdir(), 'computer-use-'))
  const actionsPath = join(directory, 'actions.jsonl')
  const overlayPath = join(directory, 'overlay.bmp')

  await computerUse('start', '--overlay-out', overlayPath, '--frame-in', frame, '--actions-out', actionsPath)

  return { actionsPath, overlayPath }
}

// The engine saves the overlay as it exits, which is after stop returns.
const waitForOverlay = async (path: string): Promise<void> => {
  if (Bun.file(path).size >= FRAME_WIDTH * FRAME_HEIGHT * BYTES_PER_PIXEL) {
    return
  }

  await Bun.sleep(OVERLAY_POLL_MS)
  await waitForOverlay(path)
}

// A frame with a noisy background, and a noisy object wherever it is asked for.
const makeFrame = (objectAt?: { x: number; y: number }): Buffer => {
  const header = Buffer.alloc(BMP_HEADER_BYTES)

  header.write('BM', 0)
  header.writeUInt32LE(BMP_HEADER_BYTES + TEST_FRAME_SIZE * TEST_FRAME_SIZE * BYTES_PER_PIXEL, 2)
  header.writeUInt32LE(BMP_HEADER_BYTES, 10)
  header.writeUInt32LE(BMP_INFO_BYTES, 14)
  header.writeInt32LE(TEST_FRAME_SIZE, 18)
  header.writeInt32LE(-TEST_FRAME_SIZE, 22)
  header.writeUInt16LE(1, 26)
  header.writeUInt16LE(BYTES_PER_PIXEL * 8, 28)

  const pixels = Buffer.alloc(TEST_FRAME_SIZE * TEST_FRAME_SIZE * BYTES_PER_PIXEL)

  for (let y = 0; y < TEST_FRAME_SIZE; y += 1) {
    for (let x = 0; x < TEST_FRAME_SIZE; x += 1) {
      const isObject =
        objectAt && x >= objectAt.x && x < objectAt.x + OBJECT_SIZE && y >= objectAt.y && y < objectAt.y + OBJECT_SIZE
      // Different arithmetic for each, so the object only looks like itself.
      const level = isObject ? (((x - objectAt.x) * 53 + (y - objectAt.y) * 97) % 200) + 55 : (x * 7 + y * 13) % 60
      const at = (y * TEST_FRAME_SIZE + x) * BYTES_PER_PIXEL

      pixels.fill(level, at, at + BYTES_PER_PIXEL - 1)
      pixels[at + BYTES_PER_PIXEL - 1] = 255
    }
  }

  return Buffer.concat([header, pixels])
}

const waitForMark = async (
  id: number,
  isWanted: (mark: IMarkState) => boolean,
  startedMs = Date.now()
): Promise<IMarkState> => {
  const { stdout } = await computerUse('status')
  const mark = (JSON.parse(stdout) as { marks?: IMarkState[] }).marks?.find((candidate) => candidate.id === id)

  if (mark && isWanted(mark)) {
    return mark
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`Mark ${id} never got there, and is ${JSON.stringify(mark)}`)
  }

  await Bun.sleep(POLL_MS)

  return waitForMark(id, isWanted, startedMs)
}

const useFakeAgent = async (): Promise<string> => {
  const agentLog = join(await mkdtemp(join(tmpdir(), 'computer-use-')), AGENT_LOG_NAME)

  env = { ...env, FAKE_AGENT_LOG: agentLog, FAKE_AGENT_CLI: CLI }
  await configure({
    timing: { wakeCooldownSeconds: 0.1 },
  })

  return agentLog
}

const useFakeWhisper = async (text: string): Promise<void> => {
  env = { ...env, FAKE_WHISPER_TEXT: text, FAKE_WHISPER_COUNTER: join(env.COMPUTER_USE_HOME ?? '', 'whisper-calls') }
  await configure({ hearing: { command: [process.execPath, 'run', join(FIXTURES, 'fake-whisper.ts')] } })
}

// Plays the audio as the microphone, with the listen hotkey (the default ctrl+shift+space) held from holdFromMs to the
// end when one is given.
const startHearing = async (audio = SPEECH, holdFromMs?: number): Promise<void> => {
  const hold = holdFromMs === undefined ? [] : ['--hold-key', String(KEY.SPACE), '--hold-from', String(holdFromMs)]

  await computerUse(
    'start',
    '--frame-in',
    TEXT_FRAME,
    '--overlay-out',
    join(env.COMPUTER_USE_HOME ?? '', 'o.bmp'),
    '--audio-in',
    audio,
    ...hold
  )
}

// The speech fixture said twice, so the engine hears two utterances. Returns the file and where the second starts.
const speechTwice = async (): Promise<{ path: string; secondFromMs: number }> => {
  const speech = await readFile(SPEECH)
  const dataAt = speech.indexOf('data') + 8
  const silence = Buffer.alloc(WAV_BYTES_PER_SECOND * SILENCE_SECONDS)
  const samples = Buffer.concat([speech.subarray(dataAt), silence, speech.subarray(dataAt), silence])
  const header = Buffer.alloc(WAV_HEADER_BYTES)
  const path = join(env.COMPUTER_USE_HOME ?? '', 'twice.wav')

  // RIFF and the format chunk, then a data chunk of the new length.
  speech.copy(header, 0, 0, WAV_HEADER_BYTES - 8)
  header.writeUInt32LE(WAV_HEADER_BYTES - 8 + samples.length, 4)
  header.write('data', WAV_HEADER_BYTES - 8)
  header.writeUInt32LE(samples.length, WAV_HEADER_BYTES - 4)
  await writeFile(path, Buffer.concat([header, samples]))

  return { path, secondFromMs: Math.round(((speech.length - dataAt) / WAV_BYTES_PER_SECOND + SILENCE_SECONDS) * 1000) }
}

const waitForTurns = async (agentLog: string, count: number, startedMs = Date.now()): Promise<IAgentTurn[]> => {
  const file = Bun.file(agentLog)
  const turns = (await file.exists())
    ? (await file.text())
        .trim()
        .split('\n')
        // The file exists a moment before its first line does.
        .filter(Boolean)
        .map((line) => JSON.parse(line) as IAgentTurn)
    : []

  if (turns.length >= count) {
    return turns
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`Only ${turns.length} agent turns happened`)
  }

  await Bun.sleep(POLL_MS)

  return waitForTurns(agentLog, count, startedMs)
}

const waitForCapture = async (isOn: boolean, startedMs = Date.now()): Promise<void> => {
  const { stdout } = await computerUse('status')

  if ((JSON.parse(stdout) as { isCapturing: boolean }).isCapturing === isOn) {
    return
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`Capture never became ${isOn}`)
  }

  await Bun.sleep(POLL_MS)
  await waitForCapture(isOn, startedMs)
}

const readMessages = async (): Promise<string[]> => {
  const { stdout } = await computerUse('status')

  return (JSON.parse(stdout) as { messages: string[] }).messages
}

const waitForMessage = async (message: string, startedMs = Date.now()): Promise<void> => {
  if ((await readMessages()).includes(message)) {
    return
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`'${message}' never appeared`)
  }

  await Bun.sleep(POLL_MS)
  await waitForMessage(message, startedMs)
}

const waitForMessageToGo = async (message: string, startedMs = Date.now()): Promise<void> => {
  if (!(await readMessages()).includes(message)) {
    return
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`'${message}' never went away`)
  }

  await Bun.sleep(POLL_MS)
  await waitForMessageToGo(message, startedMs)
}

const waitForMonitor = async (name: string, startedMs = Date.now()): Promise<void> => {
  const { stdout } = await computerUse('status')
  const { monitors } = JSON.parse(stdout) as { monitors: Record<string, { text: string }> }

  if (monitors[name]?.text) {
    return
  }

  if (Date.now() - startedMs > AGENT_TURN_TIMEOUT_MS) {
    throw new Error(`Monitor '${name}' never read anything`)
  }

  await Bun.sleep(POLL_MS)
  await waitForMonitor(name, startedMs)
}

describe('[cli] Vision', () => {
  beforeEach(async () => {
    env = { ...process.env, COMPUTER_USE_HOME: await mkdtemp(join(tmpdir(), 'computer-use-home-')) }
    config = {}
    await configure(BASE_CONFIG)
  })

  afterEach(async () => {
    await computerUse('stop')
  })

  test('should save the whole screen at the size models accept', async () => {
    // Arrange
    await startOnSavedFrame()

    // Act
    const { stdout } = await computerUse('look')

    // Assert
    const result = JSON.parse(stdout) as Record<string, unknown>
    const image = await readFile(result.path as string)

    expect(result).toStrictEqual({
      path: expect.any(String),
      region: { x: 0, y: 0, width: FRAME_WIDTH, height: FRAME_HEIGHT },
      imageWidth: IMAGE_LONG_EDGE,
      imageHeight: Math.round((FRAME_HEIGHT * IMAGE_LONG_EDGE) / FRAME_WIDTH),
      captureTimeNs: expect.any(Number),
    })
    expect(image.subarray(1, 4).toString()).toBe('PNG')
  })

  test('should enlarge a region to the same size', async () => {
    // Arrange
    await startOnSavedFrame()

    // Act
    const { stdout } = await computerUse('look', '--grid', '350', '250', '300', '150')

    // Assert
    expect(JSON.parse(stdout)).toStrictEqual({
      path: expect.any(String),
      region: { x: 350, y: 250, width: 300, height: 150 },
      imageWidth: IMAGE_LONG_EDGE,
      imageHeight: IMAGE_LONG_EDGE / 2,
      captureTimeNs: expect.any(Number),
    })
  })

  test('should refuse a region outside the screen', async () => {
    // Arrange
    await startOnSavedFrame()

    // Act
    const { exitCode, stderr } = await computerUse('look', '5000', '0', '10', '10')

    // Assert
    expect(exitCode).toBe(1)
    expect(stderr).toContain('outside the screen')
  })

  test('should click the center of the named mark and then remove it', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    const first = JSON.parse((await computerUse('mark', '100', '200', '40', '20', 'first')).stdout) as { id: number }
    const second = JSON.parse((await computerUse('mark', '300', '400', '40', '20', 'second')).stdout) as { id: number }

    // Act
    await computerUse('click', String(first.id))
    await computerUse('click', String(second.id), 'right')
    const { exitCode, stderr } = await computerUse('click', String(first.id))

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'move-to', x: 120, y: 210 },
      { type: 'click', button: 'left' },
      { type: 'move-to', x: 320, y: 410 },
      { type: 'click', button: 'right' },
    ])
    expect(exitCode).toBe(1)
    expect(stderr).toContain('No mark')
  })

  test('should press a combination and release it in reverse', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    // Act
    await computerUse('press', 'ctrl+s')

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'key-down', key: 0xe0 },
      { type: 'key-down', key: 0x16 },
      { type: 'key-up', key: 0x16 },
      { type: 'key-up', key: 0xe0 },
    ])
  })

  test('should press a key as many times as asked in one command', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    // Act
    await computerUse('press', 'down', '3')

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'key-down', key: 0x51 },
      { type: 'key-up', key: 0x51 },
      { type: 'key-down', key: 0x51 },
      { type: 'key-up', key: 0x51 },
      { type: 'key-down', key: 0x51 },
      { type: 'key-up', key: 0x51 },
    ])
  })

  test('should press the keys that move through a long list', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    // Act
    await computerUse('press', 'end')
    await computerUse('press', 'pagedown')

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'key-down', key: 0x4d },
      { type: 'key-up', key: 0x4d },
      { type: 'key-down', key: 0x4e },
      { type: 'key-up', key: 0x4e },
    ])
  })

  test('should refuse a repeat count that is not a whole number from 1', async () => {
    // Arrange
    await startOnSavedFrame()

    // Act
    const { exitCode, stderr } = await computerUse('press', 'down', '0')

    // Assert
    expect(exitCode).toBe(1)
    expect(stderr).toContain('how many times')
  })

  test('should write text at a place on the overlay until it is erased', async () => {
    // Arrange
    const { overlayPath } = await startOnSavedFrame()
    const firstLetterPixel = async (): Promise<number> => {
      const image = await readFile(overlayPath)
      const pixels = image.readUInt32LE(10)
      const isTopDown = image.readInt32LE(22) < 0
      const row = isTopDown ? 10 : FRAME_HEIGHT - 1 - 10
      const offset = pixels + (row * FRAME_WIDTH + 100) * BYTES_PER_PIXEL

      return image.readUInt32LE(offset)
    }

    // Act
    const { stdout } = await computerUse('write', '100', '10', 'hello', 'michal')
    await computerUse('stop')
    await waitForOverlay(overlayPath)

    // Assert
    expect((JSON.parse(stdout) as { id: number }).id).toBe(1)
    expect(await firstLetterPixel()).not.toBe(0)
  })

  test('should tap the center of a place in one step', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    // Act
    await computerUse('tap', '100', '200', '40', '20', 'known', 'button')
    await computerUse('tap', '--right', '300', '400', '40', '20', 'other')

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'move-to', x: 120, y: 210 },
      { type: 'click', button: 'left' },
      { type: 'move-to', x: 320, y: 410 },
      { type: 'click', button: 'right' },
    ])
  })

  test(
    'should keep a mark on its object as it moves, report it lost, and find it again',
    async () => {
      // Arrange
      const directory = await mkdtemp(join(tmpdir(), 'computer-use-'))
      const first = join(directory, 'first.bmp')
      const moved = join(directory, 'moved.bmp')
      const gone = join(directory, 'gone.bmp')

      await writeFile(first, makeFrame(OBJECT_AT))
      await writeFile(moved, makeFrame(OBJECT_MOVED_TO))
      await writeFile(gone, makeFrame())
      await computerUse(
        'start',
        '--overlay-out',
        join(directory, 'o.bmp'),
        '--frame-in',
        first,
        '--frame-in',
        moved,
        '--frame-in',
        gone
      )

      const { stdout } = await computerUse(
        'mark',
        String(OBJECT_AT.x),
        String(OBJECT_AT.y),
        String(OBJECT_SIZE),
        String(OBJECT_SIZE),
        'baba'
      )
      const { id } = JSON.parse(stdout) as { id: number }

      // Act
      const atNewPlace = await waitForMark(id, ({ x }) => x === OBJECT_MOVED_TO.x)
      const whenGone = await waitForMark(id, ({ isLost }) => isLost)
      const refused = await computerUse('click', String(id))
      const whenBack = await waitForMark(id, ({ isLost, x }) => !isLost && x === OBJECT_AT.x)

      // Assert
      expect(atNewPlace.y).toBe(OBJECT_MOVED_TO.y)
      expect(atNewPlace.isLost).toBe(false)
      expect(whenGone.label).toBe('baba')
      expect(refused.stderr).toContain('lost its object')
      expect(whenBack.y).toBe(OBJECT_AT.y)
    },
    TRACKING_TEST_TIMEOUT_MS
  )

  test('should draw a mark on the overlay', async () => {
    // Arrange
    const { overlayPath } = await startOnSavedFrame()

    // Act
    await computerUse('mark', '100', '200', '40', '20', 'target')
    await computerUse('stop')
    await waitForOverlay(overlayPath)

    // Assert
    const image = await readFile(overlayPath)
    const pixels = image.readUInt32LE(10)
    const isTopDown = image.readInt32LE(22) < 0
    const row = isTopDown ? 200 : FRAME_HEIGHT - 1 - 200
    const pixel = image.subarray(
      pixels + (row * FRAME_WIDTH + 120) * BYTES_PER_PIXEL,
      pixels + (row * FRAME_WIDTH + 120) * BYTES_PER_PIXEL + BYTES_PER_PIXEL
    )

    expect([...pixel].sort((left, right) => left - right)).toStrictEqual([0, 255, 255, 255])
  })

  test('should report an action it is not allowed to perform and keep running', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'computer-use-'))

    await computerUse('start', '--overlay-out', join(directory, 'overlay.bmp'), '--frame-in', FRAME)

    // Act
    const { exitCode, stderr } = await computerUse('press', 'enter')
    const look = await computerUse('look')

    // Assert
    expect(exitCode).toBe(1)
    expect(stderr).toContain('--allow-input')
    expect(look.exitCode).toBe(0)
  })

  test(
    'should read text with its place on the screen',
    async () => {
      // Arrange
      await startOnSavedFrame(TEXT_FRAME)

      // Act
      const { stdout } = await computerUse('read', '50', '10', '300', '80')

      // Assert
      const { regions, captureTimeNs } = JSON.parse(stdout) as IReadResult
      const line = regions.region?.find(({ text }) => text.includes('Larissa'))

      expect(captureTimeNs).toBeGreaterThan(0)
      expect(line?.x).toBeGreaterThan(90)
      expect(line?.x).toBeLessThan(110)
      expect(line?.y).toBeGreaterThan(25)
      expect(line?.y).toBeLessThan(50)
      // The first read loads the recognizer, which can take seconds on a cold machine.
    },
    OCR_TEST_TIMEOUT_MS
  )

  test('should start resumed agent turns from reflex wakes, one at a time', async () => {
    // Arrange
    const agentLog = await useFakeAgent()

    await startOnSavedFrame()

    // Act
    const { stdout } = await computerUse('reflex', 'start', 'tests/fixtures/reflex-wakes.ts')
    const turns = await waitForTurns(agentLog, 2)
    await computerUse('reflex', 'stop', String((JSON.parse(stdout) as { id: number }).id))

    // Assert
    const [first, second] = turns
    const sessionFlag = (turn: IAgentTurn | undefined): string | undefined => turn?.args[turn.args.indexOf('-p') + 2]
    const sessionId = (turn: IAgentTurn | undefined): string | undefined => turn?.args[turn.args.indexOf('-p') + 3]

    expect(sessionFlag(first)).toBe('--session-id')
    expect(sessionFlag(second)).toBe('--resume')
    expect(sessionId(second)).toBe(sessionId(first))
    expect(first?.args[first.args.indexOf('-p') + 1]).toContain('nothing good')
    expect(second?.startedMs).toBeGreaterThanOrEqual(first?.endedMs ?? Infinity)
  })

  test('should wake the agent when a reflex fails', async () => {
    // Arrange
    const agentLog = await useFakeAgent()

    await startOnSavedFrame()

    // Act
    await computerUse('reflex', 'start', 'tests/fixtures/reflex-throws.ts')
    const [turn] = await waitForTurns(agentLog, 1)

    // Assert
    expect(turn?.args.join(' ')).toContain('stopped by itself')
  })

  test('should answer an ask with the reply of the agent', async () => {
    // Arrange
    await useFakeAgent()
    await startOnSavedFrame()

    // Act
    const { stdout } = await computerUse('ask', 'where do I go?')

    // Assert
    expect(stdout.trim()).toBe('fake reply')
  })

  test('should show several messages at once and keep those of a reflex when the agent clears its own', async () => {
    // Arrange
    await startOnSavedFrame()

    const { stdout } = await computerUse('reflex', 'start', 'tests/fixtures/reflex-says.ts')
    const { id } = JSON.parse(stdout) as { id: number }

    await waitForMessage('from the reflex')

    // Act
    await computerUse('say', 'first')
    await computerUse('say', 'second')
    const shown = await readMessages()
    await computerUse('say', '')
    const afterClear = await readMessages()
    await computerUse('reflex', 'stop', String(id))

    // Assert
    expect(shown).toStrictEqual(['from the reflex', 'first', 'second'])
    expect(afterClear).toStrictEqual(['from the reflex'])
  })

  test('should print a monitor with its place on every command until it is stopped', async () => {
    // Arrange
    await startOnSavedFrame(TEXT_FRAME)
    await computerUse('monitor', 'city', '50', '10', '300', '80')
    await waitForMonitor('city')

    // Act
    const { stdout } = await computerUse('mark', '1', '2', '3', '4', 'anything')
    await computerUse('monitor', 'city', 'stop')
    const stopped = await computerUse('mark', '1', '2', '3', '4', 'anything')

    // Assert
    const { monitors } = JSON.parse(stdout) as { monitors: Record<string, { text: string; box: { x: number } }> }

    expect(monitors.city?.text).toContain('Larissa')
    expect(monitors.city?.box.x).toBeGreaterThan(90)
    expect(monitors.city?.box.x).toBeLessThan(110)
    expect(stopped.stdout).not.toContain('monitors')
  })

  test('should stop capturing when nothing needs the screen and start again for a look', async () => {
    // Arrange
    await configure({ timing: { captureIdleSeconds: 0 } })
    await startOnSavedFrame()
    await waitForCapture(false)

    // Act
    const { exitCode } = await computerUse('look')
    const { stdout } = await computerUse('status')

    // Assert
    expect(exitCode).toBe(0)
    expect((JSON.parse(stdout) as { isCapturing: boolean }).isCapturing).toBe(true)
  })

  test('should start an agent turn from what is said while the listen hotkey is held, however short', async () => {
    // Arrange
    const agentLog = await useFakeAgent()

    await useFakeWhisper('Yes.')

    // Act
    await startHearing(SPEECH, 0)
    await waitForMessage('Heard: Yes.')
    const [turn] = await waitForTurns(agentLog, 1)

    // Assert
    expect(turn?.args[turn.args.indexOf('-p') + 1]).toBe('The user said to you: Yes.')
  })

  test(
    'should ignore speech without the listen hotkey unless always listening',
    async () => {
      // Arrange
      const agentLog = await useFakeAgent()

      // A turn that lasts until the speech has long ended.
      env = { ...env, FAKE_AGENT_TURN_MS: '4000' }
      await useFakeWhisper('open the map')

      // Act
      await startHearing()
      await computerUse('ask', 'are you there')
      const turns = await waitForTurns(agentLog, 1)

      // Assert
      expect(turns.map((turn) => turn.args[turn.args.indexOf('-p') + 1])).toStrictEqual(['are you there'])
      expect(await Bun.file(env.FAKE_WHISPER_COUNTER ?? '').exists()).toBe(false)
    },
    VOICE_TEST_TIMEOUT_MS
  )

  test(
    'should speak what the agent says in a spoken turn before its say returns, one text at a time',
    async () => {
      // Arrange
      const agentLog = await useFakeAgent()
      const voiceLog = join(env.COMPUTER_USE_HOME ?? '', 'voice.jsonl')

      env = { ...env, FAKE_AGENT_SAYS: 'first|second', FAKE_VOICE_LOG: voiceLog, FAKE_VOICE_MS: '700' }
      await useFakeWhisper('show me around')
      await configure({
        speaking: { enabled: true, command: [process.execPath, 'run', join(FIXTURES, 'fake-voice.ts')] },
      })

      // Act
      await startHearing(SPEECH, 0)
      const [turn] = await waitForTurns(agentLog, 1)

      // Assert
      const spoken = (await readFile(voiceLog, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { text: string; startedMs: number; endedMs: number })
      const [first, second] = turn?.said ?? []
      const spokenFirst = spoken.find(({ text }) => text === 'first')
      const spokenSecond = spoken.find(({ text }) => text === 'second')

      expect(first?.returnedMs).toBeGreaterThanOrEqual(spokenFirst?.endedMs ?? Infinity)
      expect(spokenSecond?.startedMs).toBeGreaterThanOrEqual(first?.returnedMs ?? Infinity)
      expect(second?.returnedMs).toBeGreaterThanOrEqual(spokenSecond?.endedMs ?? Infinity)
    },
    VOICE_TEST_TIMEOUT_MS
  )

  test(
    'should cut off a running turn when the user holds the listen hotkey to ask something new',
    async () => {
      // Arrange
      const agentLog = await useFakeAgent()
      const { path, secondFromMs } = await speechTwice()

      // Still running when the key is pressed, about four seconds in.
      env = { ...env, FAKE_AGENT_TURN_MS: '3000' }
      await useFakeWhisper('open the map|no, open the inventory')
      await configure({ hearing: { alwaysListening: true } })

      // Act
      await startHearing(path, secondFromMs)
      const turns = await waitForTurns(agentLog, 1)

      // Assert
      const prompt = turns[0]?.args[turns[0].args.indexOf('-p') + 1]

      expect(prompt).toBe('You were interrupted. The user said to you: no, open the inventory')
      expect(turns).toHaveLength(1)
    },
    VOICE_TEST_TIMEOUT_MS
  )

  test(
    'should hand what it overhears to the agent while always listening, until told to stop',
    async () => {
      // Arrange
      const agentLog = await useFakeAgent()

      env = { ...env, FAKE_WHISPER_GAP_MS: '1500' }
      await useFakeWhisper('they said the meeting moved to three|is that in the calendar')
      await configure({ hearing: { alwaysListening: true } })

      // Act
      await startHearing((await speechTwice()).path)
      const [turn] = await waitForTurns(agentLog, 1)
      await computerUse('listen', 'off')
      const { stdout } = await computerUse('status')

      // Assert
      expect(turn?.args[turn.args.indexOf('-p') + 1]).toBe(
        'Heard nearby, maybe not meant for you:\nthey said the meeting moved to three'
      )
      expect((JSON.parse(stdout) as { isAlwaysListening: boolean }).isAlwaysListening).toBe(false)
    },
    VOICE_TEST_TIMEOUT_MS
  )

  test('should show what a quiet agent is doing, and remove that when it finishes', async () => {
    // Arrange
    await useFakeAgent()

    env = { ...env, FAKE_AGENT_TURN_MS: '1500' }
    await configure({ timing: { statusAfterSeconds: 0 } })
    await startOnSavedFrame()

    // Act
    const turn = computerUse('ask', 'anything')
    await waitForMessage('Still working: fake thought')
    await turn
    await waitForMessageToGo('Still working: fake thought')

    // Assert
    expect(await readMessages()).toStrictEqual([])
  })

  test('should warn when a quiet agent keeps repeating a command', async () => {
    // Arrange
    await useFakeAgent()

    env = { ...env, FAKE_AGENT_TURN_MS: '1500', FAKE_AGENT_REPEATS: '3' }
    await configure({ timing: { statusAfterSeconds: 0 } })
    await startOnSavedFrame()

    // Act
    const turn = computerUse('ask', 'anything')
    await waitForMessage('May be stuck, repeating: > Bash computer-use look')

    // Assert
    expect((await turn).exitCode).toBe(0)
  })

  test('should keep the thinking of the agent in its log', async () => {
    // Arrange
    await useFakeAgent()
    await startOnSavedFrame()

    // Act
    await computerUse('ask', 'anything')
    const log = await Bun.file(join(tmpdir(), 'computer-use', 'agent.log')).text()

    // Assert
    expect(log).toContain('anything')
    expect(log).toContain('fake thought')
    expect(log).toContain('$0.0010')
  })

  test('should replay a recording without the engine', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'computer-use-'))
    const recording = join(directory, 'recording.jsonl')

    await writeFile(
      recording,
      `${JSON.stringify({ captureTimeNs: 1, text: { counter: 'one' } })}\n${JSON.stringify({ captureTimeNs: 2, text: { counter: 'two' } })}\n`
    )

    // Act
    const { stdout } = await computerUse('replay', 'tests/fixtures/reflex-wakes.ts', recording)

    // Assert
    expect(stdout.trim().split('\n')).toStrictEqual(['1 wake nothing good', '2 wake nothing good'])
  })
})
