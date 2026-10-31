import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = '47712'
const FRAME = 'app/runtime/tests/fixtures/ets2-night.bmp'
const FRAME_WIDTH = 960
const FRAME_HEIGHT = 620
const IMAGE_LONG_EDGE = 1568
const BYTES_PER_PIXEL = 4
const OVERLAY_POLL_MS = 50
const ENV = { ...process.env, FAMILIAR_PORT: PORT }

interface IResult {
  exitCode: number
  stdout: string
  stderr: string
}

const familiar = async (...args: string[]): Promise<IResult> => {
  const child = Bun.spawn([process.execPath, 'app/cli/familiar.ts', ...args], { env: ENV, stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])

  return { exitCode: await child.exited, stdout, stderr }
}

const startOnSavedFrame = async (): Promise<{ actionsPath: string; overlayPath: string }> => {
  const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
  const actionsPath = join(directory, 'actions.jsonl')
  const overlayPath = join(directory, 'overlay.bmp')

  await familiar('start', '--overlay-out', overlayPath, '--frame-in', FRAME, '--actions-out', actionsPath)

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

describe('[cli] Familiar', () => {
  afterEach(() => familiar('stop'))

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

  test('should click the center of the newest mark and then remove it', async () => {
    // Arrange
    const { actionsPath } = await startOnSavedFrame()

    await familiar('mark', '100', '200', '40', '20', 'first')
    await familiar('mark', '300', '400', '40', '20', 'second')

    // Act
    await familiar('click')
    await familiar('click', 'right')
    const { exitCode, stderr } = await familiar('click')

    // Assert
    const actions = (await readFile(actionsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)

    expect(actions).toStrictEqual([
      { type: 'move-to', x: 320, y: 410 },
      { type: 'click', button: 'left' },
      { type: 'move-to', x: 120, y: 210 },
      { type: 'click', button: 'right' },
    ])
    expect(exitCode).toBe(1)
    expect(stderr).toContain('Nothing to click')
  })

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
})
