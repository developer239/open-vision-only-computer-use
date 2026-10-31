import { appendFileSync, writeFileSync } from 'node:fs'
import type { IReadResult } from '../runtime/src/protocol'
import { loadReflex } from './reflex'
import type { ISeen } from './reflex'

const [reflexPath = '', recordingPath = '', reflexId = ''] = process.argv.slice(2)
const PORT = process.env.FAMILIAR_PORT ?? '47711'
const MS_PER_SECOND = 1000

const post = async <TResult>(name: string, args: unknown): Promise<TResult> => {
  const response = await fetch(`http://127.0.0.1:${PORT}/${name}`, { method: 'POST', body: JSON.stringify(args) })
  const result = (await response.json()) as TResult & { error?: string }

  if (result.error) {
    throw new Error(result.error)
  }

  return result
}

const reflex = await loadReflex(reflexPath)

// Ids start over with each engine, and an old run must not end up in this recording.
writeFileSync(recordingPath, '')

const intervalMs = MS_PER_SECOND / reflex.rateHz
let state = reflex.initialState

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

// Ends the process on any failure, which the server reports to the agent.
const run = (): Promise<void> =>
  tick().catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })

await run()
