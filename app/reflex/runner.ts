import { appendFileSync, writeFileSync } from 'node:fs'
import { config } from '../shared/config'
import type { IReadResult } from '../shared/protocol'
import { type ISeen, loadReflex } from './reflex'

const MS_PER_SECOND = 1000

const post = async <TResult>(name: string, args: unknown): Promise<TResult> => {
  const response = await fetch(`http://127.0.0.1:${config.server.port}/${name}`, {
    method: 'POST',
    body: JSON.stringify(args),
  })
  const result = (await response.json()) as TResult & { error?: string }

  if (result.error) {
    throw new Error(result.error)
  }

  return result
}

// Runs a reflex in its own process until it fails, which ends the process; the server reports that to the agent.
export const runReflex = async ([reflexPath = '', recordingPath = '', reflexId = '']: string[]): Promise<void> => {
  const reflex = await loadReflex(reflexPath)
  const intervalMs = MS_PER_SECOND / reflex.rateHz
  let state = reflex.initialState

  // Ids start over with each engine, and an old run must not end up in this recording.
  writeFileSync(recordingPath, '')

  const tick = async (): Promise<void> => {
    const startedMs = Date.now()
    const { captureTimeNs, regions } = await post<IReadResult>('read', { regions: reflex.regions })
    const text = Object.fromEntries(
      Object.entries(regions).map(([name, lines]) => [name, lines.map((line) => line.text).join('\n')])
    )
    const seen: ISeen = { captureTimeNs, text }

    appendFileSync(recordingPath, `${JSON.stringify(seen)}\n`)

    const result = reflex.tick(seen, state)
    ;({ state } = result)

    if (result.say !== undefined) {
      await post('say', { text: result.say, reflex: reflexId })
    }

    if (result.wake !== undefined) {
      await post('wake', { text: result.wake })
    }

    setTimeout(() => void run(), Math.max(0, intervalMs - (Date.now() - startedMs)))
  }

  const run = (): Promise<void> =>
    tick().catch((error: unknown) => {
      console.error(error)
      process.exit(1)
    })

  await run()
}
