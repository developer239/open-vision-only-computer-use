const DEFAULT_PORT = 8099
const LOCAL_MODEL = 'ggml-org/gemma-4-E2B-it-GGUF:Q4_0'
const HEALTH_CHECK_MS = 250
const START_TIMEOUT_MS = 600_000
const MAX_ANSWER_TOKENS = 40

export interface IDecision<TOption extends string> {
  state: string
  instructions: string
  options: Record<TOption, string>
}

export interface ILocalModel extends Disposable {
  url: string
}

// Runs the local model in its own process, so a long load or a crash in it can
// never touch the engine. The first start downloads the model.
export const startLocalModel = async (port = DEFAULT_PORT): Promise<ILocalModel> => {
  const server = Bun.spawn(
    [
      'llama-server',
      '-hf',
      LOCAL_MODEL,
      '--port',
      String(port),
      '-ngl',
      '999',
      '-c',
      '2048',
      '--jinja',
      // Reasoning would use up the answer tokens and leave the answer empty.
      '--reasoning-budget',
      '0',
    ],
    { stdout: 'ignore', stderr: 'ignore' }
  )
  const url = `http://127.0.0.1:${port}`

  // Also covers a crash or process.exit, where `using` would not get to run.
  process.on('exit', () => server.kill())

  const deadline = Date.now() + START_TIMEOUT_MS

  while (Date.now() < deadline) {
    // Waits for one process to become ready, so the attempts cannot run together.
    // oxlint-disable-next-line no-await-in-loop
    const isReady = await fetch(`${url}/health`).then(
      (response) => response.ok,
      () => false
    )
    if (isReady) {
      return { url, [Symbol.dispose]: () => server.kill() }
    }

    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(HEALTH_CHECK_MS)
  }

  server.kill()
  throw new Error(`The local model did not start within ${START_TIMEOUT_MS} ms`)
}

// Asks the model to pick one option. A grammar forces the answer to be one of
// them, so the type of the result can be trusted.
export const decide = async <const TOption extends string>(
  model: ILocalModel,
  { state, instructions, options }: IDecision<TOption>
): Promise<TOption> => {
  const names = Object.keys(options) as TOption[]
  const choices = names.map((name) => `- ${name}: ${options[name]}`).join('\n')
  const response = await fetch(`${model.url}/v1/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({
      messages: [
        { role: 'system', content: `${instructions}\nOptions:\n${choices}\nReply with one option.` },
        { role: 'user', content: state },
      ],
      temperature: 0,
      max_tokens: MAX_ANSWER_TOKENS,
      cache_prompt: true,
      response_format: { type: 'json_schema', json_schema: { schema: { type: 'string', enum: names } } },
    }),
  })

  if (!response.ok) {
    throw new Error(`The local model answered ${response.status}`)
  }

  const { choices: answers } = (await response.json()) as { choices: { message: { content: string } }[] }
  const answer = answers[0]?.message.content

  if (!answer) {
    throw new Error('The local model gave no answer')
  }

  return JSON.parse(answer) as TOption
}
