import { existsSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { productName } from '../../package.json'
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
// TCP's port numbers, without 0, which would make the server pick one the CLI cannot know.
const LAST_PORT = 65_535

export const BIN_DIRECTORY = IS_COMPILED ? dirname(process.execPath) : join(REPOSITORY, 'build')
// What ships beside the programs, such as the speech model: Contents/Resources in a macOS app, the program folder
// anywhere else, which in a checkout is build/.
const RESOURCES = basename(dirname(BIN_DIRECTORY)) === 'Contents' ? join(BIN_DIRECTORY, '../Resources') : BIN_DIRECTORY
// Runs this command line app again, with other arguments.
// The name people see: the app, its installer, its menu and its settings folder.
export const APP_NAME = productName
export const SELF = IS_COMPILED ? [process.execPath] : [process.execPath, Bun.main]
export const TEMP_DIRECTORY = join(tmpdir(), 'computer-use')
// Names the agent turn that sent a command.
export const TURN_HEADER = 'computer-use-turn'

const userFolder = (): string => {
  if (process.env.COMPUTER_USE_HOME) {
    return resolve(process.env.COMPUTER_USE_HOME)
  }

  if (process.platform === 'win32') {
    if (!process.env.APPDATA) {
      throw new Error('APPDATA is not set, so there is no folder for Vision. Set COMPUTER_USE_HOME to one.')
    }

    return join(process.env.APPDATA, APP_NAME)
  }

  return join(homedir(), 'Library/Application Support', APP_NAME)
}

// The agent's working folder, where it keeps memory/<app>.md, and where config.toml lives.
export const HOME = userFolder()
export const USER_CONFIG = join(HOME, 'config.toml')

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

// The engine reports a key pressed while Ctrl and Shift are held, so those two cannot be the key itself.
const HOTKEY_KEYS = Object.keys(KEY).filter((name) => name !== 'CTRL' && name !== 'SHIFT')

export const hotkeyKey = (hotkey: string): number => {
  const name = hotkey.startsWith(HOTKEY_PREFIX) ? hotkey.slice(HOTKEY_PREFIX.length).toUpperCase() : ''

  if (!HOTKEY_KEYS.includes(name)) {
    throw new Error(`Hotkey '${hotkey}' must be ctrl+shift+ and one of: ${HOTKEY_KEYS.join(' ').toLowerCase()}`)
  }

  return KEY[name] ?? 0
}

const validate = ({ timing, server, hotkeys }: IConfig): void => {
  for (const [key, seconds] of Object.entries(timing)) {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`${USER_CONFIG}: timing.${key} must be a number of seconds from 0`)
    }
  }

  if (!Number.isInteger(server.port) || server.port < 1 || server.port > LAST_PORT) {
    throw new Error(`${USER_CONFIG}: server.port must be a whole number from 1 to ${LAST_PORT}`)
  }

  if (hotkeyKey(hotkeys.listen) === hotkeyKey(hotkeys.alwaysListening)) {
    throw new Error(`${USER_CONFIG}: hotkeys.listen and hotkeys.alwaysListening must be different keys`)
  }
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

  validate(config)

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

// A starting config.toml: every setting, commented out, ready to be changed.
export const configTemplate = (): string =>
  (DEFAULTS as string)
    .split('\n')
    .map((line) => (line && !line.startsWith('#') ? `# ${line}` : line))
    .join('\n')

export const readPersonality = (): string =>
  config.agent.personality ? readFileSync(config.agent.personality, 'utf8') : PERSONALITY

const PATH_MARKER = '<computer-use-path>'

// An app opened from the Finder gets a bare PATH, without where people install claude and the like, so a release
// on macOS takes the PATH their login shell sets up.
const userPath = (key: string): string | undefined => {
  if (!IS_COMPILED || process.platform !== 'darwin') {
    return process.env[key]
  }

  if (!process.env.SHELL) {
    throw new Error('SHELL is not set, so Vision cannot find the programs installed for you')
  }

  // Interactive as well, because zsh reads ~/.zshrc only then, and that is where Claude Code's install guide puts its
  // folder. The markers keep out whatever the shell's startup files print.
  const shell = Bun.spawnSync(
    [process.env.SHELL, '-l', '-i', '-c', `printf '${PATH_MARKER}%s${PATH_MARKER}' "$PATH"`],
    { stdin: 'ignore', stderr: 'ignore' }
  )
  const path = shell.stdout.toString().split(PATH_MARKER)[1]

  if (shell.exitCode !== 0 || path === undefined) {
    throw new Error(`${process.env.SHELL} exited with code ${shell.exitCode} without printing your PATH`)
  }

  return path
}

let childEnv: Record<string, string | undefined> | undefined

// For programs Vision starts, which find its own first: the computer-use command for the agent, and whatever a
// release bundles.
export const childEnvironment = (): Record<string, string | undefined> => {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'

  // The resolved folder, as the agent runs elsewhere and a relative one would point somewhere else for it.
  childEnv ??= {
    ...process.env,
    COMPUTER_USE_HOME: HOME,
    [key]: [BIN_DIRECTORY, userPath(key)].filter(Boolean).join(delimiter),
  }

  return childEnv
}
