import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const MODEL_DIRECTORY = 'models'
const HUB = 'https://huggingface.co/onnx-community'
const name = process.argv[2] ?? 'rfdetr_nano'
const base = `${HUB}/${name}-ONNX/resolve/main`

const readJson = async <TResult>(file: string): Promise<TResult> => (await (await fetch(`${base}/${file}`)).json()) as TResult

const { id2label } = await readJson<{ id2label: Record<string, string> }>('config.json')
const { size } = await readJson<{ size: { width: number } }>('preprocessor_config.json')
// Class ids have gaps, and every id up to the highest needs its own slot.
const classCount = Math.max(...Object.keys(id2label).map(Number)) + 1
const labels = Array.from({ length: classCount }, (_, id) => id2label[id] ?? '')

await mkdir(MODEL_DIRECTORY, { recursive: true })
await Bun.write(join(MODEL_DIRECTORY, `${name}.json`), JSON.stringify({ inputSize: size.width, labels }))
await Bun.write(join(MODEL_DIRECTORY, `${name}.onnx`), await fetch(`${base}/onnx/model.onnx`))

console.log(`Saved ${MODEL_DIRECTORY}/${name}.onnx`)
