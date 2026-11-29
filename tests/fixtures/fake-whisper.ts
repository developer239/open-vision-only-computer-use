import { appendFileSync, existsSync, readFileSync } from 'node:fs'

// Hears the texts in FAKE_WHISPER_TEXT, separated by |, one per call and the last one from then on. Each call after
// the first waits FAKE_WHISPER_GAP_MS, so a second utterance arrives once the first is being acted on.
const texts = (process.env.FAKE_WHISPER_TEXT ?? '').split('|')
const counter = process.env.FAKE_WHISPER_COUNTER ?? ''
const calls = existsSync(counter) ? readFileSync(counter, 'utf8').length : 0

appendFileSync(counter, '.')

if (calls > 0) {
  await Bun.sleep(Number(process.env.FAKE_WHISPER_GAP_MS ?? 0))
}

console.log(texts[Math.min(calls, texts.length - 1)])
