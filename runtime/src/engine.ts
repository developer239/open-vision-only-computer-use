import type { DrawItem, IDrawList, ISnapshot } from './protocol'

// stdout carries the protocol, so a stray console.log would corrupt it.
console.log = console.error

// Runs once per snapshot. While it is busy the engine keeps going and newer
// snapshots replace older ones, so scripts always see the present.
export const onSnapshot = async (draw: (snapshot: ISnapshot) => DrawItem[] | Promise<DrawItem[]>): Promise<void> => {
  const decoder = new TextDecoder()
  let pending = ''

  for await (const chunk of Bun.stdin.stream()) {
    pending += decoder.decode(chunk, { stream: true })

    const lines = pending.split('\n')
    pending = lines.pop() ?? ''

    const newest = lines.at(-1)
    if (newest === undefined) {
      continue
    }

    const snapshot = JSON.parse(newest) as ISnapshot
    const { frameId, captureTimeNs } = snapshot
    const list: IDrawList = { frameId, captureTimeNs, items: await draw(snapshot) }

    process.stdout.write(`${JSON.stringify(list)}\n`)
  }
}
