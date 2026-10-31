# Familiar

A companion that watches your screen, understands it, shows what it thinks on an overlay, and can act with the mouse and keyboard. It only uses what is on screen and what the OS openly exposes. It never reads or injects into another process's memory.

## How it fits together

- `app/engine/` is the native process, in C++23. It owns the main thread, the overlay, screen capture and object detection.
- `app/runtime/` is the TypeScript side, run by Bun as a child process of the engine. Scripts live here.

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
