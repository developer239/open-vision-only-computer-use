import type { Action, DrawItem, IColor, IRegion, ITrackedMark } from '../shared/protocol'
import { send } from './engine'

export interface IMark extends IRegion {
  label: string
  isLost?: boolean
}

interface IMessage {
  text: string
  // What the agent says, apart from what Familiar itself reports.
  isFromAgent: boolean
}

const MAGENTA: IColor = { r: 255, g: 0, b: 255, a: 255 }
const WHITE: IColor = { r: 255, g: 255, b: 255, a: 255 }
const GREY: IColor = { r: 175, g: 175, b: 175, a: 255 }
const RED: IColor = { r: 255, g: 60, b: 60, a: 255 }
const GREEN: IColor = { r: 0, g: 255, b: 120, a: 255 }
const PANEL: IColor = { r: 0, g: 0, b: 0, a: 220 }
const TEXT_SCALE = 2
const LINE_HEIGHT = 18
const SAY_COLUMNS = 70
// Below the bar games tend to keep along the top of the screen.
const SAY_X = 40
const SAY_Y = 120
const TRAIL_MS = 6000
const AGENT_MESSAGE_MS = 45_000
const AGENT_MESSAGES_KEPT = 3

export const marks = new Map<number, IMark>()
const written = new Map<number, { x: number; y: number; text: string }>()
const messages = new Map<string, IMessage>()
const trail: IMark[] = []
let nextMark = 1
let nextWritten = 1
let nextAgentMessage = 1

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

const text = (x: number, y: number, content: string, color: IColor): DrawItem => ({
  type: 'text',
  x,
  y,
  text: content,
  color,
  scale: TEXT_SCALE,
  background: PANEL,
})

const markItems = (): DrawItem[] =>
  [...marks.values()].flatMap(({ x, y, width, height, label, isLost }): DrawItem[] => {
    const color = isLost ? RED : MAGENTA

    return [
      // A white ring keeps the mark visible on a magenta background.
      { type: 'rect', x: x - 1, y: y - 1, width: width + 2, height: height + 2, color: WHITE, isFilled: false },
      { type: 'rect', x, y, width, height, color, isFilled: false },
      // Below the box, where it covers nothing the box needs at any zoom.
      text(x, y + height + 2, isLost ? `${label} (lost)` : label, color),
    ]
  })

// Marks the agent is done with stay a moment, so the user can follow what it did.
const trailItems = (): DrawItem[] =>
  trail.flatMap(({ x, y, width, height, label }): DrawItem[] => [
    { type: 'rect', x, y, width, height, color: GREEN, isFilled: false },
    text(x, y + height + 2, label, GREEN),
  ])

const messageItems = (): DrawItem[] =>
  [...messages.values()]
    .flatMap(({ text: content, isFromAgent }) => wrap(content).map((line) => ({ line, isFromAgent })))
    .map(({ line, isFromAgent }, index) => text(SAY_X, SAY_Y + index * LINE_HEIGHT, line, isFromAgent ? GREY : WHITE))

// Notes reach the user but stay out of looks, where they would hide the screen.
export const show = (actions: Action[] = []): Promise<unknown> =>
  send({
    command: 'show',
    items: [...[...written.values()].map(({ x, y, text: content }) => text(x, y, content, WHITE)), ...markItems()],
    notes: [...trailItems(), ...messageItems()],
    actions,
  })

export const leaveTrail = (mark: IMark): void => {
  trail.push(mark)
  setTimeout(() => {
    trail.splice(trail.indexOf(mark), 1)
    void show()
  }, TRAIL_MS)
}

// Marks follow what they are on, for which the engine has to keep seeing the screen.
export const followMarks = (): Promise<unknown> =>
  send({
    command: 'track',
    marks: [...marks].map(([id, { x, y, width, height, isLost = false }]) => ({ id, x, y, width, height, isLost })),
  })

export const addMark = (mark: IMark): number => {
  const id = nextMark
  nextMark += 1

  marks.set(id, mark)

  return id
}

export const markStates = (): object[] =>
  [...marks].map(([id, { label, x, y, width, height, isLost = false }]) => ({
    id,
    label,
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    isLost,
  }))

export const applyTracks = (tracks: ITrackedMark[]): void => {
  for (const { id, x, y, isLost } of tracks) {
    const mark = marks.get(id)

    if (mark) {
      marks.set(id, { ...mark, x, y, isLost })
    }
  }

  void show()
}

export const write = (x: number, y: number, content: string): number => {
  const id = nextWritten
  nextWritten += 1

  written.set(id, { x, y, text: content })

  return id
}

export const erase = (id: number): boolean => written.delete(id)

// Familiar's own messages, by key; an empty text removes one.
export const setMessage = (key: string, content: string): void => {
  if (content) {
    messages.set(key, { text: content, isFromAgent: false })
  } else {
    messages.delete(key)
  }
}

export const messageText = (key: string): string => messages.get(key)?.text ?? ''

export const messageTexts = (): string[] => [...messages.values()].map(({ text: content }) => content)

export const sayAsAgent = (content: string): void => {
  const key = `agent-${nextAgentMessage}`
  nextAgentMessage += 1

  messages.set(key, { text: content, isFromAgent: true })
  setTimeout(() => {
    if (messages.delete(key)) {
      void show()
    }
  }, AGENT_MESSAGE_MS)

  const agentKeys = [...messages].filter(([, { isFromAgent }]) => isFromAgent).map(([agentKey]) => agentKey)

  agentKeys.slice(0, -AGENT_MESSAGES_KEPT).forEach((oldKey) => messages.delete(oldKey))
}

export const clearAgentMessages = (): void => {
  ;[...messages].filter(([, { isFromAgent }]) => isFromAgent).forEach(([key]) => messages.delete(key))
}
