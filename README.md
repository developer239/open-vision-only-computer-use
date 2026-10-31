# Familiar

A companion that watches your screen, understands it, shows what it thinks on an overlay, and can act with the mouse and keyboard. It only uses what is on screen and what the OS openly exposes. It never reads or injects into another process's memory.

## How it fits together

- `engine/` is the native process, in C++23. It owns the main thread, the overlay and screen capture, and will own detection.
- `runtime/` is the TypeScript side, run by Bun as a child process of the engine. Scripts live here.

They exchange newline-delimited JSON over the child's stdin and stdout, typed in `engine/src/Protocol.h` and `runtime/src/protocol.ts`. Every stage only ever sees the newest value, so a slow script cannot stall the engine.

## Commands

```sh
bun install
bun run build
build/familiar -- bun run examples/hello-overlay.ts          # draw on the desktop
build/familiar -- bun --watch run examples/hello-overlay.ts  # reload the script on save
build/familiar --capture-out frame.bmp -- bun run script.ts  # also save the last captured frame
build/familiar --overlay-out frame.bmp -- bun run script.ts  # no screen access: simulated clock, offscreen overlay
bun run test
```

On exit the engine prints its frame counts and round-trip latency as one line of JSON.

The engine captures the primary monitor and leaves its own overlay out of the frames. Screen capture works on macOS only for now, so on Windows only the `--overlay-out` mode runs. The overlay needs apps to be windowed or borderless, because it cannot draw over exclusive fullscreen.
