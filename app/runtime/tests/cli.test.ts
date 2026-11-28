import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IReadResult } from '../src/protocol'

const PORT = '47712'
const FRAME = 'app/runtime/tests/fixtures/ets2-night.bmp'
const TEXT_FRAME = 'app/runtime/tests/fixtures/text.bmp'
const FRAME_WIDTH = 960
const FRAME_HEIGHT = 620
const IMAGE_LONG_EDGE = 1568
const BYTES_PER_PIXEL = 4
const OVERLAY_POLL_MS = 50
const AGENT_FIXTURE = 'app/runtime/tests/fixtures/fake-agent.ts'
const AGENT_LOG_NAME = 'agent.jsonl'
const WAKE_COOLDOWN_MS = '100'
const AGENT_TURN_TIMEOUT_MS = 15_000
const POLL_MS = 50
const NS_PER_SECOND = 1_000_000_000
const BMP_HEADER_BYTES = 54
const BMP_INFO_BYTES = 40
const TEST_FRAME_SIZE = 200
const OBJECT_SIZE = 24
const OBJECT_AT = { x: 40, y: 40 }
const OBJECT_MOVED_TO = { x: 75, y: 60 }
const TRACKING_TEST_TIMEOUT_MS = 20_000
const OCR_TEST_TIMEOUT_MS = 20_000
const SPEECH = 'app/runtime/tests/fixtures/speech.wav'
const WHISPER_EXTENSION = process.platform === 'win32' ? '.cmd' : '.sh'
let env: Record<string, string | undefined> = { ...process.env, FAMILIAR_PORT: PORT }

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
}

interface IResult {
  exitCode: number
  stdout: string
  stderr: string
}

const familiar = async (...args: string[]): Promise<IResult> => {
  const child = Bun.spawn([process.execPath, 'app/cli/familiar.ts', ...args], { env, stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])

  return { exitCode: await child.exited, stdout, stderr }
}

const startOnSavedFrame = async (frame = FRAME): Promise<{ actionsPath: string; overlayPath: string }> => {
  const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
  const actionsPath = join(directory, 'actions.jsonl')
  const overlayPath = join(directory, 'overlay.bmp')

  await familiar('start', '--overlay-out', overlayPath, '--frame-in', frame, '--actions-out', actionsPath)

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
  const { stdout } = await familiar('status')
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
  const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
  const agentLog = join(directory, AGENT_LOG_NAME)

  env = {
    ...env,
    FAMILIAR_AGENT: `${process.execPath} run ${AGENT_FIXTURE}`,
    FAMILIAR_WAKE_COOLDOWN_MS: WAKE_COOLDOWN_MS,
    FAKE_AGENT_LOG: agentLog,
  }

  return agentLog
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
  const { stdout } = await familiar('status')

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
  const { stdout } = await familiar('status')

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
  const { stdout } = await familiar('status')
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

describe('[cli] Familiar', () => {
  afterEach(async () => {
    await familiar('stop')
    env = { ...process.env, FAMILIAR_PORT: PORT }
  })

  test('should save the whole screen at the size models accept', async () => {
    // Arrange
    await startOnSavedFrame()

    // Act
    const { stdout } = await familiar('look')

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
    const { stdout } = await familiar('look', '--grid', '350', '250', '300', '150')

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
    const { exitCode, stderr } = await familiar('look', '5000', '0', '10', '10')

    // Assert
    expect(exitCode).toBe(1)
    expect(stderr).toContain('outside the screen')
  })

  test('should click the center of the named mark and then remove it', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    const first = JSON.parse((await familiar('mark', '100', '200', '40', '20', 'first')).stdout) as { id: number }
    const second = JSON.parse((await familiar('mark', '300', '400', '40', '20', 'second')).stdout) as { id: number }

    // Act
    await familiar('click', String(first.id))
    await familiar('click', String(second.id), 'right')
    const { exitCode, stderr } = await familiar('click', String(first.id))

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
    await familiar('press', 'ctrl+s')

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
    await familiar('press', 'down', '3')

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
    await familiar('press', 'end')
    await familiar('press', 'pagedown')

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
    const { exitCode, stderr } = await familiar('press', 'down', '0')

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
    const { stdout } = await familiar('write', '100', '10', 'hello', 'michal')
    await familiar('stop')
    await waitForOverlay(overlayPath)

    // Assert
    expect((JSON.parse(stdout) as { id: number }).id).toBe(1)
    expect(await firstLetterPixel()).not.toBe(0)
  })

  test('should tap the center of a place in one step', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    // Act
    await familiar('tap', '100', '200', '40', '20', 'known', 'button')
    await familiar('tap', '--right', '300', '400', '40', '20', 'other')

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
      const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
      const first = join(directory, 'first.bmp')
      const moved = join(directory, 'moved.bmp')
      const gone = join(directory, 'gone.bmp')

      await writeFile(first, makeFrame(OBJECT_AT))
      await writeFile(moved, makeFrame(OBJECT_MOVED_TO))
      await writeFile(gone, makeFrame())
      await familiar(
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

      const { stdout } = await familiar(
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
      const refused = await familiar('click', String(id))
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
    await familiar('mark', '100', '200', '40', '20', 'target')
    await familiar('stop')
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
    const directory = await mkdtemp(join(tmpdir(), 'familiar-'))

    await familiar('start', '--overlay-out', join(directory, 'overlay.bmp'), '--frame-in', FRAME)

    // Act
    const { exitCode, stderr } = await familiar('press', 'enter')
    const look = await familiar('look')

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
      const { stdout } = await familiar('read', '50', '10', '300', '80')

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
    const { stdout } = await familiar('reflex', 'start', 'app/runtime/tests/fixtures/reflex-wakes.ts')
    const turns = await waitForTurns(agentLog, 2)
    await familiar('reflex', 'stop', String((JSON.parse(stdout) as { id: number }).id))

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
    await familiar('reflex', 'start', 'app/runtime/tests/fixtures/reflex-throws.ts')
    const [turn] = await waitForTurns(agentLog, 1)

    // Assert
    expect(turn?.args.join(' ')).toContain('stopped by itself')
  })

  test('should answer an ask with the reply of the agent', async () => {
    // Arrange
    await useFakeAgent()
    await startOnSavedFrame()

    // Act
    const { stdout } = await familiar('ask', 'where do I go?')

    // Assert
    expect(stdout.trim()).toBe('fake reply')
  })

  test('should warn about housing only after two matching reads and clear the warning once there is room', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
    const recording = join(directory, 'recording.jsonl')
    const populations = ['10/25', '23/25', '', '2A/25', '120/15', '120/15', '23/25', '23/25', '23/30', '23/30']
    const lines = populations.map((population, index) =>
      JSON.stringify({ captureTimeNs: (index + 1) * NS_PER_SECOND, text: { population } })
    )

    await writeFile(recording, `${lines.join('\n')}\n`)

    // Act
    const { stdout } = await familiar('replay', 'app/examples/aoe2-housing.ts', recording)

    // Assert
    expect(stdout.trim().split('\n')).toStrictEqual([
      '7000000000 say Build a house: population 23/25',
      '10000000000 say',
    ])
  })

  test('should tell the user when the population cannot be read for a while', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
    const recording = join(directory, 'recording.jsonl')
    const lines = Array.from({ length: 31 }, (_, index) =>
      JSON.stringify({ captureTimeNs: (index + 1) * NS_PER_SECOND, text: { population: '' } })
    )

    await writeFile(recording, `${lines.join('\n')}\n`)

    // Act
    const { stdout } = await familiar('replay', 'app/examples/aoe2-housing.ts', recording)

    // Assert
    expect(stdout.trim()).toBe('30000000000 say I cannot read the population counter')
  })

  test('should show several messages at once and keep those of a reflex when the agent clears its own', async () => {
    // Arrange
    await startOnSavedFrame()

    const { stdout } = await familiar('reflex', 'start', 'app/runtime/tests/fixtures/reflex-says.ts')
    const { id } = JSON.parse(stdout) as { id: number }

    await waitForMessage('from the reflex')

    // Act
    await familiar('say', 'first')
    await familiar('say', 'second')
    const shown = await readMessages()
    await familiar('say', '')
    const afterClear = await readMessages()
    await familiar('reflex', 'stop', String(id))

    // Assert
    expect(shown).toStrictEqual(['from the reflex', 'first', 'second'])
    expect(afterClear).toStrictEqual(['from the reflex'])
  })

  test('should print a monitor with its place on every command until it is stopped', async () => {
    // Arrange
    await startOnSavedFrame(TEXT_FRAME)
    await familiar('monitor', 'city', '50', '10', '300', '80')
    await waitForMonitor('city')

    // Act
    const { stdout } = await familiar('mark', '1', '2', '3', '4', 'anything')
    await familiar('monitor', 'city', 'stop')
    const stopped = await familiar('mark', '1', '2', '3', '4', 'anything')

    // Assert
    const { monitors } = JSON.parse(stdout) as { monitors: Record<string, { text: string; box: { x: number } }> }

    expect(monitors.city?.text).toContain('Larissa')
    expect(monitors.city?.box.x).toBeGreaterThan(90)
    expect(monitors.city?.box.x).toBeLessThan(110)
    expect(stopped.stdout).not.toContain('monitors')
  })

  test('should stop capturing when nothing needs the screen and start again for a look', async () => {
    // Arrange
    env = { ...env, FAMILIAR_CAPTURE_IDLE_MS: '0' }
    await startOnSavedFrame()
    await waitForCapture(false)

    // Act
    const { exitCode } = await familiar('look')
    const { stdout } = await familiar('status')

    // Assert
    expect(exitCode).toBe(0)
    expect((JSON.parse(stdout) as { isCapturing: boolean }).isCapturing).toBe(true)
  })

  test('should start an agent turn from speech that begins with the wake phrase', async () => {
    // Arrange
    const agentLog = await useFakeAgent()

    env = {
      ...env,
      FAMILIAR_WHISPER: `${import.meta.dir}/fixtures/fake-whisper${WHISPER_EXTENSION}`,
      FAMILIAR_SILENT: '1',
      FAKE_WHISPER_TEXT: 'Hey Familiar, where do I go?',
    }

    // Act
    await familiar(
      'start',
      '--frame-in',
      TEXT_FRAME,
      '--overlay-out',
      join(await mkdtemp(join(tmpdir(), 'familiar-')), 'o.bmp'),
      '--audio-in',
      SPEECH
    )
    const [turn] = await waitForTurns(agentLog, 1)

    // Assert
    const prompt = turn?.args[turn.args.indexOf('-p') + 1]

    expect(prompt).toContain('where do I go?')
    expect(prompt).not.toContain('Familiar,')
  })

  test('should accept the wake word alone and show what it heard while the agent works', async () => {
    // Arrange
    const agentLog = await useFakeAgent()

    env = {
      ...env,
      FAMILIAR_WHISPER: `${import.meta.dir}/fixtures/fake-whisper${WHISPER_EXTENSION}`,
      FAMILIAR_SILENT: '1',
      FAKE_WHISPER_TEXT: 'Familiar, can you hear me?',
    }

    // Act
    await familiar(
      'start',
      '--frame-in',
      TEXT_FRAME,
      '--overlay-out',
      join(await mkdtemp(join(tmpdir(), 'familiar-')), 'o.bmp'),
      '--audio-in',
      SPEECH
    )
    await waitForMessage('Heard: can you hear me?')
    const [turn] = await waitForTurns(agentLog, 1)

    // Assert
    expect(turn?.args[turn.args.indexOf('-p') + 1]).toContain('can you hear me?')
  })

  test('should show what a quiet agent is doing, and remove that when it finishes', async () => {
    // Arrange
    await useFakeAgent()

    env = { ...env, FAMILIAR_STATUS_AFTER_MS: '0', FAKE_AGENT_TURN_MS: '1500' }
    await startOnSavedFrame()

    // Act
    const turn = familiar('ask', 'anything')
    await waitForMessage('Still working: fake thought')
    await turn
    await waitForMessageToGo('Still working: fake thought')

    // Assert
    expect(await readMessages()).toStrictEqual([])
  })

  test('should warn when a quiet agent keeps repeating a command', async () => {
    // Arrange
    await useFakeAgent()

    env = { ...env, FAMILIAR_STATUS_AFTER_MS: '0', FAKE_AGENT_TURN_MS: '1500', FAKE_AGENT_REPEATS: '3' }
    await startOnSavedFrame()

    // Act
    const turn = familiar('ask', 'anything')
    await waitForMessage('May be stuck, repeating: > Bash bun run familiar look')

    // Assert
    expect((await turn).exitCode).toBe(0)
  })

  test('should keep the thinking of the agent in its log', async () => {
    // Arrange
    await useFakeAgent()
    await startOnSavedFrame()

    // Act
    await familiar('ask', 'anything')
    const log = await Bun.file(join(tmpdir(), 'familiar', 'agent.log')).text()

    // Assert
    expect(log).toContain('anything')
    expect(log).toContain('fake thought')
    expect(log).toContain('$0.0010')
  })

  test('should replay a recording without the engine', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
    const recording = join(directory, 'recording.jsonl')

    await writeFile(
      recording,
      `${JSON.stringify({ captureTimeNs: 1, text: { counter: 'one' } })}\n${JSON.stringify({ captureTimeNs: 2, text: { counter: 'two' } })}\n`
    )

    // Act
    const { stdout } = await familiar('replay', 'app/runtime/tests/fixtures/reflex-wakes.ts', recording)

    // Assert
    expect(stdout.trim().split('\n')).toStrictEqual(['1 wake nothing good', '2 wake nothing good'])
  })
})
