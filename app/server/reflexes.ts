import { join } from 'node:path'
import { childEnvironment, SELF, TEMP_DIRECTORY } from '../shared/config'
import { wake } from './agent'
import { setMessage, show } from './overlay'

interface IReflexProcess {
  path: string
  recording: string
  process: Bun.Subprocess
}

export const reflexes = new Map<number, IReflexProcess>()
let nextReflex = 1

// The source comes with the request, as the agent may be on another machine.
export const startReflex = async (name: string, source: string): Promise<{ id: number; recording: string }> => {
  const id = nextReflex
  nextReflex += 1

  const path = join(TEMP_DIRECTORY, `reflex-${id}-${name}`)
  const recording = join(TEMP_DIRECTORY, `reflex-${id}.jsonl`)
  const log = join(TEMP_DIRECTORY, `reflex-${id}.log`)

  await Bun.write(path, source)

  const child = Bun.spawn([...SELF, 'reflex_run', path, recording, String(id)], {
    env: childEnvironment(),
    stdin: 'ignore',
    stdout: Bun.file(log),
    stderr: Bun.file(log),
    windowsHide: true,
    onExit: (_, exitCode) => {
      setMessage(`reflex-${id}`, '')
      void show()

      // Stopping a reflex removes it first, so only a failure is still here.
      if (reflexes.delete(id)) {
        wake(`Reflex ${id} (${path}) stopped by itself with code ${exitCode}. Its log is ${log}.`)
      }
    },
  })

  reflexes.set(id, { path, recording, process: child })

  return { id, recording }
}

export const stopReflex = (id: number): void => {
  const reflex = reflexes.get(id)
  if (!reflex) {
    throw new Error(`No reflex ${id}`)
  }

  reflexes.delete(id)
  reflex.process.kill()
}

export const stopReflexes = (): void => {
  ;[...reflexes.keys()].forEach(stopReflex)
}
