// The newline-delimited JSON spoken with the engine. Its C++ counterpart is
// engine/src/Protocol.h, and the two change together.
export interface IDetectedObject {
  label: string
  confidence: number
  x: number
  y: number
  width: number
  height: number
}

export interface ISnapshot {
  frameId: number
  captureTimeNs: number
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
  | { type: 'text'; x: number; y: number; text: string; color: IColor }

export interface IDrawList extends Pick<ISnapshot, 'frameId' | 'captureTimeNs'> {
  items: DrawItem[]
}
