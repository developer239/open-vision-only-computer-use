import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ENGINE = process.env.FAMILIAR_ENGINE ?? 'build/familiar'
const FRAME_RATE = 60
const STALL_SECONDS = 0.5
const STALL_FRAMES = STALL_SECONDS * FRAME_RATE
const BMP_PIXEL_OFFSET_FIELD = 10
const BMP_HEIGHT_FIELD = 22
const BMP_BYTES_PER_PIXEL = 4
const OFFSCREEN_WIDTH = 640
const OFFSCREEN_HEIGHT = 360
const DETECTOR_MODEL = 'models/rfdetr_nano.onnx'

interface IRun {
  exitCode: number
  stats: { frames: number; drawLists: number; renders: number }
  imagePath: string
}

const runFixture = async (fixture: string, engineOptions: string[] = []): Promise<IRun> => {
  const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
  const imagePath = join(directory, 'overlay.bmp')
  const engine = Bun.spawn(
    [
      ENGINE,
      '--overlay-out',
      imagePath,
      ...engineOptions,
      '--',
      process.execPath,
      'run',
      `apps/runtime/tests/fixtures/${fixture}.ts`,
    ],
    { stderr: 'ignore' }
  )
  const output = await new Response(engine.stdout).text()

  return { exitCode: await engine.exited, stats: JSON.parse(output), imagePath }
}

const readPixel = async (path: string, x: number, y: number): Promise<number[]> => {
  const image = await readFile(path)
  const pixels = image.readUInt32LE(BMP_PIXEL_OFFSET_FIELD)
  const isTopDown = image.readInt32LE(BMP_HEIGHT_FIELD) < 0
  const row = isTopDown ? y : OFFSCREEN_HEIGHT - 1 - y
  const offset = pixels + (row * OFFSCREEN_WIDTH + x) * BMP_BYTES_PER_PIXEL

  return [...image.subarray(offset, offset + BMP_BYTES_PER_PIXEL)].sort((left, right) => left - right)
}

describe('[engine] Runtime process', () => {
  test('should draw what the script returns', async () => {
    // Act
    const { exitCode, stats, imagePath } = await runFixture('draw-square')

    // Assert
    expect(exitCode).toBe(0)
    expect(stats.renders).toBeGreaterThan(0)
    expect(await readPixel(imagePath, 110, 60)).toStrictEqual([0, 255, 255, 255])
    expect(await readPixel(imagePath, 10, 10)).toStrictEqual([0, 0, 0, 0])
  })

  test('should keep producing frames while the script blocks its event loop', async () => {
    // Act
    const { exitCode, stats } = await runFixture('block-event-loop')

    // Assert
    expect(exitCode).toBe(0)
    expect(stats.frames).toBeGreaterThanOrEqual(STALL_FRAMES * 0.9)
    expect(stats.drawLists).toBeLessThan(stats.frames / 2)
  })

  // Needs `bun tools/fetch-detector.ts` and a GPU, so it does not run in CI.
  test.skipIf(!existsSync(DETECTOR_MODEL))('should detect the car in a saved game frame', async () => {
    // Act
    const { exitCode, stats } = await runFixture('expect-parked-car', [
      '--frame-in',
      'apps/runtime/tests/fixtures/ets2-night.bmp',
      '--detector',
      DETECTOR_MODEL,
    ])

    // Assert
    expect(exitCode).toBe(0)
    expect(stats.frames).toBeGreaterThan(0)
  })

  test('should record the actions of the script in order', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'familiar-'))
    const actionsPath = join(directory, 'actions.jsonl')

    // Act
    const { exitCode } = await runFixture('send-actions', ['--actions-out', actionsPath])

    // Assert
    const lines = (await readFile(actionsPath, 'utf8')).trim().split('\n')

    expect(exitCode).toBe(0)
    expect(lines.map((line) => JSON.parse(line))).toStrictEqual([
      { type: 'move-to', x: 10, y: 20 },
      { type: 'key-down', key: 0x1a },
      { type: 'key-up', key: 0x1a },
    ])
  })

  test('should exit with 1 when the script acts without being allowed to', async () => {
    // Act
    const { exitCode } = await runFixture('send-actions')

    // Assert
    expect(exitCode).toBe(1)
  })

  test('should exit with the code of the script', async () => {
    // Act
    const { exitCode } = await runFixture('exit-with-code')

    // Assert
    expect(exitCode).toBe(7)
  })

  test('should exit with 1 when the script breaks the protocol', async () => {
    // Act
    const { exitCode, stats } = await runFixture('invalid-message')

    // Assert
    expect(exitCode).toBe(1)
    expect(stats.drawLists).toBe(0)
  })
})
