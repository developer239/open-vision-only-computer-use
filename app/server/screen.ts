import type { Command, IReadResult, IRegion } from '../shared/protocol'
import { send } from './engine'

interface IMonitorValue {
  text: string
  // Where the text is, so the agent knows where to click. Absent until first read.
  box?: IRegion
  secondsOld: number
}

const MONITOR_INTERVAL_MS = 1000
const CAPTURE_CHECK_MS = 1000
const MS_PER_SECOND = 1000

export const monitorRegions = new Map<string, IRegion>()
const monitorReads = new Map<string, { text: string; box: IRegion; readMs: number }>()
let isCapturing = true
let lastObservedMs = 0

export const capturing = (): boolean => isCapturing

const switchCapture = (isOn: boolean): Promise<unknown> => {
  isCapturing = isOn

  return send({ command: 'capture', isOn })
}

// Resolves once a current frame is in.
export const keepCapturing = async (): Promise<void> => {
  lastObservedMs = Date.now()

  if (!isCapturing) {
    await switchCapture(true)
  }
}

export const observe = async <TResult>(command: Command): Promise<TResult> => {
  await keepCapturing()

  return send<TResult>(command)
}

// Seeing the screen costs the whole machine a copy of every frame, so it stops when nobody looks.
export const stopCaptureWhenIdle = (idleMs: number, isNeeded: () => boolean): void => {
  setInterval(() => {
    if (isCapturing && !isNeeded() && monitorRegions.size === 0 && Date.now() - lastObservedMs > idleMs) {
      void switchCapture(false)
    }
  }, CAPTURE_CHECK_MS)
}

export const readMonitors = async (): Promise<void> => {
  if (monitorRegions.size > 0) {
    const { regions } = await observe<IReadResult>({ command: 'read', regions: Object.fromEntries(monitorRegions) })

    for (const [name, lines] of Object.entries(regions)) {
      const [first] = lines

      // A failed read keeps the last value, whose age then shows that it is getting old.
      if (first && monitorRegions.has(name)) {
        const { text: _, ...box } = first

        monitorReads.set(name, { text: lines.map(({ text }) => text).join(' '), box, readMs: Date.now() })
      }
    }
  }

  setTimeout(() => void readMonitors().catch(console.error), MONITOR_INTERVAL_MS)
}

export const setMonitor = (name: string, region?: IRegion): void => {
  if (region) {
    monitorRegions.set(name, region)
  } else {
    monitorRegions.delete(name)
    monitorReads.delete(name)
  }
}

export const monitorValues = (): Record<string, IMonitorValue> =>
  Object.fromEntries(
    [...monitorRegions.keys()].map((name): [string, IMonitorValue] => {
      const read = monitorReads.get(name)

      return [
        name,
        read
          ? { text: read.text, box: read.box, secondsOld: Math.round((Date.now() - read.readMs) / MS_PER_SECOND) }
          : { text: '', secondsOld: 0 },
      ]
    })
  )
