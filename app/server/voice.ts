import { unlink } from 'node:fs/promises'
import { HOME, childEnvironment, config, hotkeyKey } from '../shared/config'
import { TurnInterrupted, hold, logAgent, overhear, release, request } from './agent'
import { send } from './engine'
import { setMessage, show } from './overlay'

const ACKNOWLEDGEMENT = 'Okay'
const VOICE_MESSAGE = 'voice'
const MODE_MESSAGE = 'mode'
// The engine writes each utterance as a 44-byte WAV header and 16 kHz mono 16-bit samples (Speech.cpp).
const WAV_HEADER_BYTES = 44
const WAV_BYTES_PER_MS = 32
// A female voice each system ships with: Samantha on macOS, Zira on Windows, which its hints pick.
const SYSTEM_VOICE =
  process.platform === 'win32'
    ? [
        'powershell',
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Speech; $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer; $voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female); $voice.Speak([Console]::In.ReadToEnd())',
      ]
    : ['say', '-v', 'Samantha']
const LISTEN_KEY = hotkeyKey(config.hotkeys.listen)
const ALWAYS_LISTENING_KEY = hotkeyKey(config.hotkeys.alwaysListening)

let isAlwaysListening = false
let speech: Promise<unknown> = Promise.resolve()
// Speech queued before the latest interruption is skipped when its turn comes.
let speechEpoch = 0
let speaking: Bun.Subprocess | undefined
const transcribing = new Set<Bun.Subprocess>()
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

export const toggleAlwaysListening = (): Promise<unknown> => setAlwaysListening(!isAlwaysListening)

// While the listen hotkey is held, Familiar stops talking and doing, and records the user.
const startTalking = (): Promise<unknown> => {
  hold()
  stopSpeaking()
  setMessage(VOICE_MESSAGE, `Listening, until you let go of ${config.hotkeys.listen}...`)

  return Promise.all([show(), send({ command: 'record', isOn: true })])
}

const stopTalking = (): Promise<unknown> => {
  setMessage(VOICE_MESSAGE, 'Hearing...')

  return Promise.all([show(), send({ command: 'record', isOn: false })])
}

// Nothing was asked, so what was waiting may go on.
const giveUpTalking = (message: string): Promise<unknown> => {
  release()
  setMessage(VOICE_MESSAGE, message)

  return show()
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
  setMessage(VOICE_MESSAGE, `Heard: ${goal}`)
  void speak(ACKNOWLEDGEMENT).catch(console.error)
  void show()

  // An agent that never used say would otherwise leave the user waiting in silence.
  const text = await reply.catch((error: unknown) => {
    logAgent(`[voice] ${(error as Error).message}`)

    // The request that cut it off has the screen and the voice now.
    if (!(error instanceof TurnInterrupted)) {
      setMessage(VOICE_MESSAGE, `Could not finish: ${(error as Error).message}`)
      void show()
    }

    return ''
  })

  if (text) {
    await speak(text)
  }
}

const overhearSpeech = (heard: string, isOwnVoice: boolean): void => {
  logAgent(`[heard${isOwnVoice ? ' while speaking' : ''}] ${heard}`)

  // Over its own voice the microphone mostly hears Familiar itself.
  if (!isOwnVoice) {
    overhear(heard)
  }
}

const transcribe = async (path: string): Promise<string> => {
  const { command, model, language } = config.hearing
  const whisper = Bun.spawn([...command, '-m', model, '-f', path, '-nt', '-np', '-l', language], {
    cwd: HOME,
    env: childEnvironment(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  })

  transcribing.add(whisper)

  const [text, errors] = await Promise.all([new Response(whisper.stdout).text(), new Response(whisper.stderr).text()])
  const exitCode = await whisper.exited

  transcribing.delete(whisper)
  await unlink(path)

  if (exitCode !== 0) {
    throw new Error(`${command.join(' ')} failed with code ${exitCode}: ${errors.trim().split('\n').at(-1)}`)
  }

  // Whisper writes sounds in brackets, such as [BLANK_AUDIO].
  return text.replaceAll(/\[[^\]]*\]|\([^)]*\)/gu, '').trim()
}

const transcribeAndOverhear = async (path: string, isOwnVoice: boolean): Promise<void> => {
  isTranscribing = true

  try {
    const heard = await transcribe(path)

    if (heard) {
      overhearSpeech(heard, isOwnVoice)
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
    await transcribeAndOverhear(next.path, next.isOwnVoice)
  }
}

// What the room says matters only while always listening, and then only the newest: a backlog would answer things
// said long ago.
export const hear = async (path: string): Promise<void> => {
  if (!isAlwaysListening) {
    return unlink(path)
  }

  const startedMs = Date.now() - (Bun.file(path).size - WAV_HEADER_BYTES) / WAV_BYTES_PER_MS
  const isOwnVoice = isSpeaking || lastSpokeMs >= startedMs

  if (isTranscribing) {
    heardWhileBusy = { path, isOwnVoice }
    return undefined
  }

  return transcribeAndOverhear(path, isOwnVoice)
}

// What the user said while holding the listen hotkey is for Familiar, however short.
export const onRecorded = async (path: string | undefined): Promise<unknown> => {
  if (!path) {
    return giveUpTalking('')
  }

  const heard = await transcribe(path).catch((error: unknown) => {
    void giveUpTalking(`Could not hear: ${(error as Error).message}`)

    return undefined
  })

  if (heard === undefined) {
    return undefined
  }

  logAgent(`[heard] ${heard}`)

  return heard ? actOnRequest(heard) : giveUpTalking('')
}

// Leaves nothing talking or transcribing behind when Familiar stops.
export const stopVoice = (): void => {
  stopSpeaking()

  for (const whisper of transcribing) {
    whisper.kill()
  }
}

export const onHotkey = (key: number, isDown: boolean): void => {
  if (key === LISTEN_KEY) {
    void (isDown ? startTalking() : stopTalking()).catch((error: unknown) =>
      logAgent(`[voice] ${(error as Error).message}`)
    )
  } else if (key === ALWAYS_LISTENING_KEY && isDown) {
    void toggleAlwaysListening()
  }
}
