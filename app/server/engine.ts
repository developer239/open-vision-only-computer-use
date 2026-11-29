import type { Command, EngineEvent } from '../shared/protocol'

interface IResponse {
  id: number
  error?: string
}

const pending = new Map<number, (response: IResponse) => void>()
let nextId = 1

// The engine answers in its own order: input in the order sent, observations whenever they finish.
export const send = async <TResult>(command: Command): Promise<TResult> => {
  const id = nextId
  nextId += 1

  const response = new Promise<IResponse>((resolve) => pending.set(id, resolve))

  process.stdout.write(`${JSON.stringify({ ...command, id })}\n`)

  const { error, id: _, ...result } = await response
  if (error) {
    throw new Error(error)
  }

  return result as TResult
}

// Runs until the engine closes stdin: F12, or it is shutting down.
export const receive = async (onEvent: (event: EngineEvent) => void): Promise<void> => {
  const decoder = new TextDecoder()
  let received = ''

  for await (const chunk of Bun.stdin.stream()) {
    received += decoder.decode(chunk, { stream: true })

    const lines = received.split('\n')
    received = lines.pop() ?? ''

    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as EngineEvent | IResponse

      if ('event' in message) {
        onEvent(message)
      } else {
        pending.get(message.id)?.(message)
        pending.delete(message.id)
      }
    }
  }
}
