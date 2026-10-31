import { afterAll, describe, expect, test } from 'bun:test'
import { decide } from '../src/decide'

interface IChatRequest {
  messages: { role: string; content: string }[]
  response_format: { json_schema: { schema: { enum: string[] } } }
}

const requests: IChatRequest[] = []
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: async (request) => {
    requests.push((await request.json()) as IChatRequest)

    return Response.json({ choices: [{ message: { content: '"heal"' } }] })
  },
})
const model = { url: `http://127.0.0.1:${server.port}`, [Symbol.dispose]: () => undefined }

afterAll(() => server.stop(true))

describe('[runtime] Decisions', () => {
  test('should restrict the model to the options and return its choice', async () => {
    // Act
    const answer = await decide(model, {
      state: 'health: low',
      instructions: 'Pick the next action.',
      options: { heal: 'Drink a potion', fight: 'Attack' },
    })

    // Assert
    expect(answer).toBe('heal')
    expect(requests[0]?.response_format.json_schema.schema.enum).toStrictEqual(['heal', 'fight'])
    expect(requests[0]?.messages[1]).toStrictEqual({ role: 'user', content: 'health: low' })
    expect(requests[0]?.messages[0]?.content).toContain('- heal: Drink a potion')
  })
})
