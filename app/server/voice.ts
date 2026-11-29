import { unlink } from 'node:fs/promises'
import { HOME, childEnvironment, config, hotkeyKey } from '../shared/config'
import { hold, logAgent, overhear, release, request } from './agent'
import { setMessage, show } from './overlay'

const LISTENING_MS = 10_000
// Speech recognition writes this many ways, and people drop the greeting.
const WAKE_PHRASE = /^\W*(?:(?:hey|hi|okay|ok)\W+)?famil\w*\W*|\b(?:hey|hi|okay|ok)\W+famil\w*\W*/iu
// The name, which speech recognition would otherwise spell as whatever it sounds like.
const HEARING_HINT = 'Hey Familiar.'
const FOLLOW_UP_MINIMUM_WORDS = 3
const ACKNOWLEDGEMENT = 'Okay'
const VOICE_MESSAGE = 'voice'
const MODE_MESSAGE = 'mode'
// The engine writes each utterance as a 44-byte WAV header and 16 kHz mono 16-bit samples (Speech.cpp).
const WAV_HEADER_BYTES = 44
const WAV_BYTES_PER_MS = 32
const SYSTEM_VOICE =
  process.platform === 'win32'
    ? [
        'powershell',
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak([Console]::In.ReadToEnd())',
      ]
    : ['say']
const LISTEN_KEY = hotkeyKey(config.hotkeys.listen)
const ALWAYS_LISTENING_KEY = hotkeyKey(config.hotkeys.alwaysListening)

let isAlwaysListening = false
let listeningUntilMs = 0
let speech: Promise<unknown> = Promise.resolve()
// Speech queued before the latest interruption is skipped when its turn comes.
let speechEpoch = 0
let speaking: Bun.Subprocess | undefined
let transcribing: Bun.Subprocess | undefined
let isSpeaking = false
let lastSpokeMs = 0
let isTranscribing = false
let heardWhileBusy: { path: string; isOwnVoice: boolean } | undefined

export const alwaysListening = (): boolean => isAlwaysListening

export const setAlwaysListening = (isOn: boolean): Promise<unknown> => {
  isAlwaysListening = isOn
  setMessage(MODE_MESSAGE, isOn ? `Always listening (${config.hotkeys.alwaysListening} to stop)` : '')

  return show()
}

const stopListening = (): void => {
  listeningUntilMs = 0
  setMessage(VOICE_MESSAGE, '')
}

const startListening = (): Promise<unknown> => {
  listeningUntilMs = Date.now() + LISTENING_MS
  setMessage(VOICE_MESSAGE, 'Listening...')

  // Nothing was asked in time, so what was waiting may go on.
  setTimeout(() => {
    if (listeningUntilMs !== 0 && Date.now() >= listeningUntilMs) {
      stopListening()
      release()
      void show()
    }
  }, LISTENING_MS)

  return show()
}

// The user is about to ask for something: Familiar stops talking and doing, and listens.
const listenForRequest = (): Promise<unknown> => {
  hold()
  stopSpeaking()

  return startListening()
}

const speakNow = async (text: string, epoch: number): Promise<void> => {
  if (epoch !== speechEpoch) {
    return
  }

  const command = config.speaking.command.length > 0 ? config.speaking.command : SYSTEM_VOICE

  isSpeaking = true

  try {
    speaking = Bun.spawn(command, {
      cwd: HOME,
      env: childEnvironment(),
      stdin: Buffer.from(text),
      stdout: 'ignore',
      windowsHide: true,
    })

    const exitCode = await speaking.exited

    if (exitCode !== 0 && epoch === speechEpoch) {
      throw new Error(`Speaking with ${command.join(' ')} failed with code ${exitCode}`)
    }
  } finally {
    isSpeaking = false
    lastSpokeMs = Date.now()
  }
}

// Which speech is still wanted: whatever was asked for before the latest cut-off is not.
export const speechGeneration = (): number => speechEpoch

// One at a time and in order. Resolves once this text has been spoken, or cut off.
export const speak = (text: string, epoch = speechEpoch): Promise<void> => {
  if (!config.speaking.enabled) {
    return Promise.resolve()
  }

  const spoken = speech.then(() => speakNow(text, epoch))

  speech = spoken.catch(() => undefined)

  return spoken
}

// Cuts off what is being said and drops what was queued behind it.
export const stopSpeaking = (): void => {
  speechEpoch += 1
  speaking?.kill()
}

const actOnRequest = async (goal: string): Promise<void> => {
  // Queued before anything waits, so nothing older can start or speak in between.
  const reply = request(goal)

  stopSpeaking()
  stopListening()
  setMessage(VOICE_MESSAGE, `Heard: ${goal}`)
  void speak(ACKNOWLEDGEMENT).catch(console.error)
  void show()

  // An agent that never used say would otherwise leave the user waiting in silence.
  const text = await reply

  if (text) {
    await speak(text)
  }
}

const actOnSpeech = (heard: string, isOwnVoice: boolean): Promise<void> => {
  const wakePhrase = WAKE_PHRASE.exec(heard)
  const isListening = Date.now() < listeningUntilMs

  logAgent(`[heard${isOwnVoice ? ' while speaking' : ''}] ${heard}`)

  // Over its own voice the microphone mostly hears Familiar itself, so only the wake phrase counts as the user.
  if (isOwnVoice && !wakePhrase) {
    return Promise.resolve()
  }

  if (wakePhrase) {
    const goal = heard.slice(wakePhrase.index + wakePhrase[0].length).trim()

    return goal ? actOnRequest(goal) : listenForRequest().then(() => undefined)
  }

  // Without the wake phrase, short fragments are far more often noise than a request.
  if (isListening && heard.split(/\s+/u).length >= FOLLOW_UP_MINIMUM_WORDS) {
    return actOnRequest(heard)
  }

  if (isAlwaysListening) {
    overhear(heard)
  }

  return Promise.resolve()
}

const transcribe = async (path: string): Promise<string> => {
  const { command, model, language } = config.hearing
  const whisper = Bun.spawn(
    [...command, '-m', model, '-f', path, '-nt', '-np', '-l', language, '--prompt', HEARING_HINT],
    { cwd: HOME, env: childEnvironment(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true }
  )

  transcribing = whisper

  const [text, errors] = await Promise.all([new Response(whisper.stdout).text(), new Response(whisper.stderr).text()])
  const exitCode = await whisper.exited

  await unlink(path)

  if (exitCode !== 0) {
    throw new Error(`${command.join(' ')} failed with code ${exitCode}: ${errors.trim().split('\n').at(-1)}`)
  }

  // Whisper writes sounds in brackets, such as [BLANK_AUDIO].
  return text.replaceAll(/\[[^\]]*\]|\([^)]*\)/gu, '').trim()
}

const transcribeAndAct = async (path: string, isOwnVoice: boolean): Promise<void> => {
  isTranscribing = true

  try {
    const heard = await transcribe(path)

    if (heard) {
      void actOnSpeech(heard, isOwnVoice).catch((error: unknown) => logAgent(`[voice] ${(error as Error).message}`))
    }
  } catch (error) {
    setMessage(VOICE_MESSAGE, `Could not hear: ${(error as Error).message}`)
    void show()
  } finally {
    isTranscribing = false
  }

  const next = heardWhileBusy

  heardWhileBusy = undefined

  if (next) {
    await transcribeAndAct(next.path, next.isOwnVoice)
  }
}

// Only the newest speech matters: a backlog would answer things said long ago.
export const hear = (path: string): Promise<void> => {
  const startedMs = Date.now() - (Bun.file(path).size - WAV_HEADER_BYTES) / WAV_BYTES_PER_MS
  const isOwnVoice = isSpeaking || lastSpokeMs >= startedMs

  if (isTranscribing) {
    heardWhileBusy = { path, isOwnVoice }
    return Promise.resolve()
  }

  return transcribeAndAct(path, isOwnVoice)
}

// Leaves nothing talking or transcribing behind when Familiar stops.
export const stopVoice = (): void => {
  stopSpeaking()
  transcribing?.kill()
}

export const onMenu = (item: 'listen' | 'always-listening'): void => {
  if (item === 'listen') {
    void listenForRequest()
  } else {
    void setAlwaysListening(!isAlwaysListening)
  }
}

export const onHotkey = (key: number): void => {
  if (key === LISTEN_KEY) {
    void listenForRequest()
  } else if (key === ALWAYS_LISTENING_KEY) {
    void setAlwaysListening(!isAlwaysListening)
  }
}
