import { existsSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import DEFAULTS from '../defaults/config.toml' with { type: 'text' }
import PERSONALITY from '../defaults/personality.md' with { type: 'text' }
import { KEY } from './protocol'

export interface IConfig {
  agent: { command: string[]; model: string; effort: string; personality: string }
  hearing: { command: string[]; model: string; language: string; alwaysListening: boolean }
  speaking: { enabled: boolean; command: string[] }
  hotkeys: { listen: string; alwaysListening: string }
  timing: { wakeCooldownSeconds: number; captureIdleSeconds: number; statusAfterSeconds: number }
  server: { port: number }
}

type Section = Record<string, unknown>

// A compiled release runs from its install folder, a checkout from the repository.
const IS_COMPILED = /[\\/](?:\$bunfs|~BUN)[\\/]/u.test(import.meta.dir)
const REPOSITORY = join(import.meta.dir, '../..')
const HOTKEY_PREFIX = 'ctrl+shift+'

export const BIN_DIRECTORY = IS_COMPILED ? dirname(process.execPath) : join(REPOSITORY, 'build')
// What a release ships beside its programs, such as the speech model.
const RESOURCES = IS_COMPILED && process.platform === 'darwin' ? join(BIN_DIRECTORY, '../Resources') : REPOSITORY
// Runs this command line app again, with other arguments.
export const SELF = IS_COMPILED ? [process.execPath] : [process.execPath, Bun.main]
export const TEMP_DIRECTORY = join(tmpdir(), 'familiar')

const userFolder = (): string => {
  if (process.env.FAMILIAR_HOME) {
    return resolve(process.env.FAMILIAR_HOME)
  }

  if (process.platform === 'win32') {
    if (!process.env.APPDATA) {
      throw new Error('APPDATA is not set, so there is no folder for Familiar. Set FAMILIAR_HOME to one.')
    }

    return join(process.env.APPDATA, 'Familiar')
  }

  return join(homedir(), 'Library/Application Support/Familiar')
}

// The agent's working folder, where it keeps memory/<app>.md, and where config.toml lives.
export const HOME = userFolder()
const USER_CONFIG = join(HOME, 'config.toml')

const typeOf = (value: unknown): string => (Array.isArray(value) ? 'array' : typeof value)

// Every user key must exist in the defaults with the same type, so a typo fails instead of being ignored.
const merge = (defaults: Record<string, Section>, overrides: Record<string, unknown>): Record<string, Section> =>
  Object.fromEntries(
    Object.entries(defaults).map(([name, section]) => {
      const override = overrides[name] ?? {}

      if (typeOf(override) !== 'object') {
        throw new Error(`${USER_CONFIG}: [${name}] must be a section`)
      }

      for (const [key, value] of Object.entries(override as Section)) {
        if (!(key in section)) {
          throw new Error(`${USER_CONFIG}: [${name}] has no setting '${key}'`)
        }

        const expected = section[key]

        if (
          typeOf(value) !== typeOf(expected) ||
          (Array.isArray(value) && value.some((item) => typeof item !== 'string'))
        ) {
          throw new Error(
            `${USER_CONFIG}: ${name}.${key} must be a ${typeOf(expected)} like ${JSON.stringify(expected)}`
          )
        }
      }

      return [name, { ...section, ...(override as Section) }]
    })
  )

export const hotkeyKey = (hotkey: string): number => {
  const key = hotkey.startsWith(HOTKEY_PREFIX) ? KEY[hotkey.slice(HOTKEY_PREFIX.length).toUpperCase()] : undefined

  if (key === undefined) {
    throw new Error(`Hotkey '${hotkey}' must be ctrl+shift+ and one of: ${Object.keys(KEY).join(' ').toLowerCase()}`)
  }

  return key
}

const loadConfig = (): IConfig => {
  const defaults = Bun.TOML.parse(DEFAULTS as string) as Record<string, Section>
  const overrides = (existsSync(USER_CONFIG) ? Bun.TOML.parse(readFileSync(USER_CONFIG, 'utf8')) : {}) as Record<
    string,
    Section | undefined
  >
  const unknownSections = Object.keys(overrides).filter((name) => !(name in defaults))

  if (unknownSections.length > 0) {
    throw new Error(`${USER_CONFIG}: unknown sections ${unknownSections.join(', ')}`)
  }

  const config = merge(defaults, overrides) as unknown as IConfig

  config.hearing.model = resolve(overrides.hearing?.model === undefined ? RESOURCES : HOME, config.hearing.model)

  if (config.agent.personality) {
    config.agent.personality = resolve(HOME, config.agent.personality)
  }

  hotkeyKey(config.hotkeys.listen)
  hotkeyKey(config.hotkeys.alwaysListening)

  return config
}

// Loaded once per process, which stops at once with the reason when the file is wrong.
export const config = ((): IConfig => {
  try {
    return loadConfig()
  } catch (error) {
    console.error((error as Error).message)
    process.exit(2)
  }
})()

export const readPersonality = (): string =>
  config.agent.personality ? readFileSync(config.agent.personality, 'utf8') : PERSONALITY

// An app opened from the Finder gets a bare PATH, without where people install claude and the like, so a release
// on macOS takes the PATH their login shell sets up.
const userPath = (key: string): string | undefined => {
  if (!IS_COMPILED || process.platform !== 'darwin') {
    return process.env[key]
  }

  if (!process.env.SHELL) {
    throw new Error('SHELL is not set, so Familiar cannot find the programs installed for you')
  }

  const shell = Bun.spawnSync([process.env.SHELL, '-l', '-c', 'printf %s "$PATH"'], { stderr: 'inherit' })

  if (shell.exitCode !== 0) {
    throw new Error(`${process.env.SHELL} -l exited with code ${shell.exitCode} while reading your PATH`)
  }

  return shell.stdout.toString()
}

let childEnv: Record<string, string | undefined> | undefined

// For programs Familiar starts, which find its own first: the familiar command for the agent, and whatever a
// release bundles.
export const childEnvironment = (): Record<string, string | undefined> => {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'

  childEnv ??= { ...process.env, [key]: [BIN_DIRECTORY, userPath(key)].filter(Boolean).join(delimiter) }

  return childEnv
}
