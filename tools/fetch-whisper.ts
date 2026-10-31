import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const MODEL_DIRECTORY = 'models'
const name = process.argv[2] ?? 'ggml-base.en'

await mkdir(MODEL_DIRECTORY, { recursive: true })
await Bun.write(
  join(MODEL_DIRECTORY, `${name}.bin`),
  await fetch(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${name}.bin`)
)

console.log(`Saved ${MODEL_DIRECTORY}/${name}.bin`)
