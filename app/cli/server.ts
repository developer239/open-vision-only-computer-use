import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Action, Command, DrawItem, IColor, ILookResult, IRegion } from '../runtime/src/protocol'

// stdout carries the protocol, so a stray console.log would corrupt it.
console.log = console.error

const PORT = Number(process.env.FAMILIAR_PORT ?? 47711)
const LOOKS_DIRECTORY = join(tmpdir(), 'familiar')
const MAGENTA: IColor = { r: 255, g: 0, b: 255, a: 255 }
const WHITE: IColor = { r: 255, g: 255, b: 255, a: 255 }
const PANEL: IColor = { r: 0, g: 0, b: 0, a: 220 }
const TEXT_SCALE = 2
const LINE_HEIGHT = 18
const SAY_COLUMNS = 70
const SAY_MARGIN = 40

interface IMark extends IRegion {
  label: string
}

interface IResponse {
  id: number
  error?: string
}

const pending = new Map<number, (response: IResponse) => void>()
const marks: IMark[] = []
let sayLines: string[] = []
let nextId = 1
let queue: Promise<unknown> = Promise.resolve()

// One at a time: the engine holds a single response slot, and input must keep its order.
const send = <TResult>(command: Command): Promise<TResult> => {
  const run = async (): Promise<TResult> => {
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
  const result = queue.then(run, run)
  queue = result

  return result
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

const markItems = (): DrawItem[] =>
  marks.flatMap(({ x, y, width, height, label }): DrawItem[] => [
    // A white ring keeps the mark visible on a magenta background.
    { type: 'rect', x: x - 1, y: y - 1, width: width + 2, height: height + 2, color: WHITE, isFilled: false },
    { type: 'rect', x, y, width, height, color: MAGENTA, isFilled: false },
    // Below the box, where it covers nothing the box needs at any zoom.
    { type: 'text', x, y: y + height + 2, text: label, color: MAGENTA, scale: TEXT_SCALE, background: PANEL },
  ])

const sayItems = (): DrawItem[] =>
  sayLines.map((text, index) => ({
    type: 'text',
    x: SAY_MARGIN,
    y: SAY_MARGIN + index * LINE_HEIGHT,
    text,
    color: WHITE,
    scale: TEXT_SCALE,
    background: PANEL,
  }))

const show = (actions: Action[] = []): Promise<unknown> =>
  send({ command: 'show', items: markItems(), notes: sayItems(), actions })

let looks = 0

const handle = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  if (name === 'look') {
    looks += 1

    return send<ILookResult>({
      command: 'look',
      path: join(LOOKS_DIRECTORY, `look-${looks}.png`),
      region: (args.region as IRegion | undefined) ?? null,
      hasGrid: args.hasGrid === true,
    })
  }

  if (name === 'mark') {
    marks.push(args as unknown as IMark)

    return show()
  }

  if (name === 'clear') {
    marks.length = 0
    sayLines = []

    return show()
  }

  if (name === 'say') {
    sayLines = wrap(args.text as string)

    return show()
  }

  if (name === 'click') {
    const mark = marks.pop()
    if (!mark) {
      throw new Error('Nothing to click: mark the target and check it with look first')
    }

    return show([
      { type: 'move-to', x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 },
      { type: 'click', button: (args.button as 'left' | 'right' | 'middle' | undefined) ?? 'left' },
    ])
  }

  if (name === 'act') {
    return show(args.actions as Action[])
  }

  throw new Error(`Unknown command '${name}'`)
}

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  fetch: async (request) => {
    const name = new URL(request.url).pathname.slice(1)

    if (name === 'stop') {
      setTimeout(() => process.exit(0))

      return Response.json({})
    }

    try {
      return Response.json(await handle(name, (await request.json()) as Record<string, unknown>))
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
    // Everything else is a snapshot, which only reflexes will need.
    if (!line.includes('"id":')) {
      continue
    }

    const response = JSON.parse(line) as IResponse

    pending.get(response.id)?.(response)
    pending.delete(response.id)
  }
}
