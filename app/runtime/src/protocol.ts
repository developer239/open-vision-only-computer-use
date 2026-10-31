// The newline-delimited JSON spoken with the engine. Its C++ counterpart is
// app/engine/src/Protocol.h, and the two change together.
export interface IDetectedObject {
  label: string
  confidence: number
  x: number
  y: number
  width: number
  height: number
}

export interface ITrackedObject extends IDetectedObject {
  id: number
}

export interface ISnapshot {
  frameId: number
  captureTimeNs: number
  objects: ITrackedObject[]
}

export interface IWireSnapshot extends Omit<ISnapshot, 'objects'> {
  objects: IDetectedObject[]
}

export interface IColor {
  r: number
  g: number
  b: number
  a: number
}

// All coordinates are global desktop points, across every monitor.
export type DrawItem =
  | { type: 'rect'; x: number; y: number; width: number; height: number; color: IColor; isFilled: boolean }
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number; color: IColor }
  | { type: 'text'; x: number; y: number; text: string; color: IColor; scale?: number; background?: IColor }

// USB HID usage ids, which name physical keys by position on any layout.
export const KEY = {
  A: 0x04,
  D: 0x07,
  E: 0x08,
  Q: 0x14,
  S: 0x16,
  W: 0x1a,
  ENTER: 0x28,
  ESCAPE: 0x29,
  BACKSPACE: 0x2a,
  TAB: 0x2b,
  SPACE: 0x2c,
  RIGHT: 0x4f,
  LEFT: 0x50,
  DOWN: 0x51,
  UP: 0x52,
} as const

export type Key = (typeof KEY)[keyof typeof KEY]

export type Action =
  | { type: 'move-to'; x: number; y: number }
  | { type: 'move-by'; dx: number; dy: number }
  | { type: 'click'; button: 'left' | 'right' | 'middle' }
  | { type: 'key-down'; key: Key }
  | { type: 'key-up'; key: Key }
  | { type: 'type-text'; text: string }

export interface IReply {
  items: DrawItem[]
  actions?: Action[]
}

export interface IWireReply extends Pick<ISnapshot, 'frameId' | 'captureTimeNs'>, Required<IReply> {}

export interface IRegion {
  x: number
  y: number
  width: number
  height: number
}

export interface ILookResult {
  path: string
  region: IRegion
  imageWidth: number
  imageHeight: number
  captureTimeNs: number
}

export interface ITextLine extends IRegion {
  text: string
}

export interface IReadResult {
  captureTimeNs: number
  regions: Record<string, ITextLine[]>
}

export type Command =
  // Notes reach the user but stay out of looks, where they would hide the screen.
  | { command: 'show'; items: DrawItem[]; notes: DrawItem[]; actions: Action[] }
  | { command: 'look'; path: string; region: IRegion | null; hasGrid: boolean }
  | { command: 'read'; regions: Record<string, IRegion> }
