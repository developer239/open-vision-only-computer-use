# How Vision works

What happens behind the voice: listening, turns, reflexes, marks, the processes involved and the installed app. Start with the [README](../README.md).

## Listening

Vision is meant to stay running. At rest it copies no frames and runs no model on silence: the engine only watches keys and how loud the microphone is. What it hears is transcribed locally by whisper.cpp's `whisper-cli`.

- Holding the listen hotkey stops what Vision is saying and doing and records everything until the key is let go. That recording becomes a request, however short, unless nobody spoke in it. Vision says "Okay", shows what it heard, and starts a turn.
- With always-on listening, each stretch of speech it hears goes to the agent as something overheard, and the agent decides whether it was meant for it. What it overhears while a turn runs waits and goes to the agent as one turn afterwards. What it hears while Vision itself is speaking is dropped, since that is mostly Vision.

Everything the agent shows with `say` during a spoken turn is also spoken, and `say` returns once it has been spoken, so the screen, the voice and the agent stay together. Capture turns itself on when something needs the screen and off when nothing has needed it for a while. `computer-use log` follows what the agent is thinking and doing.

## Turns

Each turn is a run of Claude Code (`claude -p`) in the Vision folder, resuming the same conversation; a new conversation begins each time Vision starts. The turn gets Vision's personality and the command reference as an appended system prompt. Its shell may run only `computer-use` commands, its other tools read and write files and search the web, and it loads none of the settings, instructions or MCP servers of the person running it. Turns run one at a time: spoken requests first, then typed goals (`computer-use ask`), then what was overheard meanwhile, then reflex wakes.

## Reflexes

A goal that means watching for something becomes a reflex: a small TypeScript file the agent writes, which reads named screen regions as text at a low rate and only uses the cloud when it has to. It can show the user a message for free, or wake the agent, which starts a new turn of the same conversation. Wakes that arrive while a turn runs become one turn, and wake turns are kept apart by a cooldown. Every tick is recorded, and `computer-use replay` runs a reflex on a recording with no engine.

An agent spends most of its steps checking things it already knows, so three things keep it from doing that. `computer-use monitor` keeps reading a region once a second, and every command then prints its text, box and age. Reflexes can show several messages at once without replacing the agent's. And `memory/<app>.md` in the Vision folder is where an agent keeps the places and sequences it has confirmed, to `tap` them in one step next time.

## Marks and clicking

An LLM can name an icon more easily than it can say where it is, so clicking goes through the overlay. The agent marks the target, looks at an enlarged image with its mark drawn in, corrects the mark if needed, and `click` then hits the center of that mark, by its id. For text, `computer-use read` gives the exact box directly. The user sees each mark and its label. Looks have the marks composited in by the engine, in the same coordinates as the overlay, because capture never contains the overlay. Overlay text is ASCII only for now.

Marks follow what they are on. Ten times a second the engine compares each mark's picture with its place, and only searches nearby if it no longer matches, so static marks cost almost nothing. `click` uses where the object is now, and a mark whose object has gone turns red and is reported as lost. Marks keep the screen being captured until they are cleared.

The agent and the screen can be on different machines: forward the port with SSH and the commands work the same, with images copied back. `ask` and wakes start the agent where the server runs, so they need Claude Code there.

## Processes

| Part     | Folder          | What it does                                                                                                                |
| -------- | --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Engine   | `app/engine/`   | Native C++23 process: the main thread, the overlay, screen capture, OCR, mark following, the microphone, hotkeys and input  |
| Server   | `app/server/`   | The engine's child process, run by Bun: agent turns, voice, marks, messages and reflexes, served to the CLI on a local port |
| CLI      | `app/cli/`      | The `computer-use` command people and agents run; one compiled binary also runs the server and reflexes                     |
| Reflexes | `app/reflex/`   | Loading a reflex and running it in its own process                                                                          |
| Shared   | `app/shared/`   | The engine protocol and the settings                                                                                        |
| Defaults | `app/defaults/` | The shipped settings and personality                                                                                        |

The engine and the server exchange newline-delimited JSON over the server's stdin and stdout, typed in `app/engine/src/Protocol.h` and `app/shared/protocol.ts`, which change together. The engine never waits on the server, so a slow server cannot stall the overlay.

## The installed app

The Finder and the Start menu start the engine with no arguments. It then listens, may use the mouse and keyboard, and runs the `computer-use` program installed next to it as its server. It writes its log to `computer-use/engine.log` in the system's temporary folder, and when it stops on an error it shows the end of that log and its path in a message box.

The tray menu's **Always listening on or off** does what its hotkey does. **Settings** opens the Vision folder, first writing a `config.toml` with every setting commented out if there is none. Settings, the personality and memory are covered in [Change Vision's settings](settings.md).

## Engine options

`computer-use start` passes its options to the engine. These run it without the real screen or input, which is how the tests run:

```sh
bun run computer-use start --overlay-out out.bmp --frame-in in.bmp   # a saved image instead of the screen, overlay drawn offscreen
bun run computer-use start --frame-in a.bmp --frame-in b.bmp ...      # change image every 2 seconds
bun run computer-use start --actions-out actions.jsonl ...            # record actions instead of performing them
bun run computer-use start --audio-in speech.wav ...                  # hear a file instead of the microphone
```

Without `--allow-input` an action is refused. With it, the engine performs actions in order, F12 stops everything, and keys still held are released on exit. The engine captures the primary monitor and leaves its own overlay out of the frames, on macOS and Windows. Coordinates are points: pixels divided by the display's scale. `move-by` sends a relative motion, and on the Windows desktop the pointer speed setting multiplies it.
