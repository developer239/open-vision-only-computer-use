// The newline-delimited JSON spoken with the engine. Its C++ counterpart is
// app/engine/src/Protocol.h, and the two change together.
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
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const FIRST_LETTER = 0x04
const DIGITS = '1234567890'
const FIRST_DIGIT = 0x1e
const FUNCTION_KEYS_ALLOWED = 11
const FIRST_FUNCTION_KEY = 0x3a

export const KEY = {
  ...Object.fromEntries(LETTERS.split('').map((letter, index) => [letter.toUpperCase(), FIRST_LETTER + index])),
  ...Object.fromEntries(DIGITS.split('').map((digit, index) => [digit, FIRST_DIGIT + index])),
  // F12 is left out because it stops everything.
  ...Object.fromEntries(
    Array.from({ length: FUNCTION_KEYS_ALLOWED }, (_, index) => [`F${index + 1}`, FIRST_FUNCTION_KEY + index])
  ),
  ENTER: 0x28,
  ESCAPE: 0x29,
  BACKSPACE: 0x2a,
  TAB: 0x2b,
  SPACE: 0x2c,
  DELETE: 0x4c,
  HOME: 0x4a,
  PAGEUP: 0x4b,
  END: 0x4d,
  PAGEDOWN: 0x4e,
  RIGHT: 0x4f,
  LEFT: 0x50,
  DOWN: 0x51,
  UP: 0x52,
  CTRL: 0xe0,
  SHIFT: 0xe1,
  ALT: 0xe2,
  WIN: 0xe3,
  CMD: 0xe3,
} as Record<string, number>

export type Key = number

export type Action =
  | { type: 'move-to'; x: number; y: number }
  | { type: 'move-by'; dx: number; dy: number }
  | { type: 'click'; button: 'left' | 'right' | 'middle' }
  | { type: 'key-down'; key: Key }
  | { type: 'key-up'; key: Key }
  | { type: 'type-text'; text: string }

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

export interface ITrackedMark extends IRegion {
  id: number
  isLost: boolean
}

export type Command =
  // Notes reach the user but stay out of looks, where they would hide the screen.
  | { command: 'show'; items: DrawItem[]; notes: DrawItem[]; actions: Action[] }
  | { command: 'look'; path: string; region: IRegion | null; hasGrid: boolean }
  | { command: 'read'; regions: Record<string, IRegion> }
  | { command: 'capture'; isOn: boolean }
  | { command: 'track'; marks: ITrackedMark[] }
  // While on, everything the microphone hears is one recording, reported when it is turned off.
  | { command: 'record'; isOn: boolean }

// What the engine reports on its own, apart from answers to commands.
export type EngineEvent =
  // A key pressed while Ctrl and Shift are held, and let go once it or either of them is.
  | { event: 'hotkey'; key: Key; isDown: boolean }
  // An utterance heard on the microphone, as a 16 kHz mono WAV file.
  | { event: 'speech'; path: string }
  // The end of a recording, with no file when nobody spoke in it.
  | { event: 'recorded'; path?: string }
  // Marks whose objects moved or were lost.
  | { event: 'tracks'; tracks: ITrackedMark[] }
  // An entry picked in the tray menu.
  | { event: 'menu'; item: 'always-listening' | 'settings' }
