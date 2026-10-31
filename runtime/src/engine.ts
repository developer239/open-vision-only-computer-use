import type { IReply, ISnapshot, IWireReply, IWireSnapshot } from './protocol'
import { createTracker } from './tracker'

// stdout carries the protocol, so a stray console.log would corrupt it.
console.log = console.error

// Runs once per snapshot. While it is busy the engine keeps going and newer
// snapshots replace older ones, so scripts always see the present.
export const onSnapshot = async (handle: (snapshot: ISnapshot) => IReply | Promise<IReply>): Promise<void> => {
  const decoder = new TextDecoder()
  const track = createTracker()
  let pending = ''

  for await (const chunk of Bun.stdin.stream()) {
    pending += decoder.decode(chunk, { stream: true })

    const lines = pending.split('\n')
    pending = lines.pop() ?? ''

    const newest = lines.at(-1)
    if (newest === undefined) {
      continue
    }

    const { frameId, captureTimeNs, objects } = JSON.parse(newest) as IWireSnapshot
    const { items, actions = [] } = await handle({ frameId, captureTimeNs, objects: track(objects) })
    const reply: IWireReply = { frameId, captureTimeNs, items, actions }

    process.stdout.write(`${JSON.stringify(reply)}\n`)
  }
}
