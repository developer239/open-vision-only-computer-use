# Familiar

Automate anything through the screen. An LLM watches your screen, shows what it is thinking on an overlay, and can use the mouse and keyboard, with a command line app as its hands and eyes. It only uses what is on screen and what the OS openly exposes. It never reads or injects into another process's memory.

## Using it

```sh
bun run familiar start --allow-input                     # F12 stops everything
bun run familiar ask "I feel stuck, where should I go?"  # start an agent on a goal
bun run familiar help                                    # the commands an agent uses
```

`ask` runs Claude Code on Haiku at medium effort. Set `FAMILIAR_MODEL` and `FAMILIAR_EFFORT` to change that. Any agent that can run shell commands and read images can use the commands directly.

`bun run familiar start --listen` is meant to stay running. At rest it copies no frames and runs no model on silence: the engine only watches keys and how loud the microphone is. Saying "Hey Familiar, ..." or pressing ctrl+shift+space and speaking becomes a goal, transcribed locally by `whisper-cli` (`bun tools/fetch-whisper.ts` fetches its model, `FAMILIAR_WHISPER` names the program). The answer is shown and spoken. Capture turns itself on when something needs the screen and off 15 seconds after. `bun run familiar log` follows what the agent is thinking and doing.

A goal that means watching for something becomes a reflex: a small TypeScript file the agent writes, which reads named screen regions as text at a low rate and only uses the cloud when it has to. It can show the user a message for free, or wake the agent, which starts a new turn of the same conversation. Turns run one at a time, wakes that arrive meanwhile become one turn, and wake turns are at least 30 seconds apart. Every tick is recorded, and `familiar replay` runs a reflex on a recording with no engine. See `app/examples/aoe2-housing.ts`.

An agent spends most of its steps checking things it already knows, so three things keep it from doing that. `familiar monitor` keeps reading a region once a second, and every command then prints its text, box and age. Reflexes can show several messages at once without replacing the agent's. And `memory/<app>.md`, ignored by git, is where an agent keeps the places and sequences it has confirmed, to `tap` them in one step next time.

The agent and the screen can be on different machines: forward the port with SSH and the commands work the same, with images copied back. `ask` and wakes start the agent where the server runs, so they need Claude Code there.

Marks follow what they are on. Ten times a second the engine compares each mark's picture with its place, and only searches nearby if it no longer matches, so static marks cost almost nothing. `click` uses where the object is now, and a mark whose object has gone turns red and is reported as lost. Marks keep the screen being captured until they are cleared.

An LLM can name an icon more easily than it can say where it is, so clicking goes through the overlay. The agent marks the target, looks at an enlarged image with its mark drawn in, corrects the mark if needed, and `click` then hits the center of that mark, by its id. For text, `familiar read` gives the exact box directly. The user sees each mark and its label. Looks have the marks composited in by the engine, in the same coordinates as the overlay, because capture never contains the overlay. Overlay text is ASCII only for now.

## How it fits together

- `app/engine/` is the native process, in C++23. It owns the main thread, the overlay, screen capture and object detection.
- `app/runtime/` is the TypeScript side, run by Bun as a child process of the engine. Scripts live here.
- `app/cli/` is the command line app. `familiar.ts` is what agents call, and `server.ts` is the child process that owns marks, reflexes and agent turns and passes commands to the engine, over a local port.

They exchange newline-delimited JSON over the child's stdin and stdout, typed in `app/engine/src/Protocol.h` and `app/runtime/src/protocol.ts`. Every stage only ever sees the newest value, so a slow script cannot stall the engine.

## Commands

```sh
bun install
bun run build
build/familiar -- bun run app/examples/hello-overlay.ts          # draw on the desktop
build/familiar -- bun --watch run app/examples/hello-overlay.ts  # reload the script on save
build/familiar --capture-out frame.bmp -- bun run script.ts  # also save the last captured frame
build/familiar --overlay-out frame.bmp -- bun run script.ts  # no screen access, offscreen overlay
bun tools/fetch-detector.ts rfdetr_nano                      # download a detector into models/
build/familiar --detector models/rfdetr_nano.onnx -- bun run app/examples/show-detections.ts
build/familiar --overlay-out out.bmp --frame-in in.bmp --detector models/rfdetr_nano.onnx -- bun run script.ts  # test on a saved image
build/familiar --detector models/rfdetr_nano.onnx --allow-input -- bun run app/examples/decide-and-point.ts  # needs llama-server
build/familiar --overlay-out out.bmp --actions-out actions.jsonl -- bun run script.ts  # record actions instead of performing them
bun run test
```

On exit the engine prints its frame counts and timings as one line of JSON.

Detection runs on the GPU through ONNX Runtime's WebGPU provider at up to 10 times a second, and scripts receive the objects in each snapshot. The test that runs it is skipped unless the model has been downloaded.

The runtime gives each object an `id` that follows it between frames. In a real game most boxes flicker, so scripts only see an object once it has lasted three detections in a row, about 200 ms.

Scripts return what to draw and what to do. Without `--allow-input` an action stops the engine with an error. With it, the engine performs actions in order, F12 stops everything, and keys still held are released on exit. `decide()` asks a local Gemma model through `llama-server` to pick one of a fixed set of options, and takes a few hundred milliseconds, so scripts run it alongside their frames rather than waiting for it.

The engine captures the primary monitor and leaves its own overlay out of the frames, on macOS and Windows. Coordinates are points: pixels divided by the display's scale. `move-by` sends a relative motion, and on the Windows desktop the pointer speed setting multiplies it.

Known issue: on Windows next to a game at full GPU load, ETS2 at 4K for example, detection drops to about one per second. The cause is not known yet.
