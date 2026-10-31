import { KEY } from '../runtime/src/protocol'

export const HELP = `See and use this computer through the screen. Coordinates are screen points.
Run each command by itself, exactly as written here, without && or ; or pipes. Other shell commands are not available.

  bun run familiar start [--allow-input]   start the engine (F12 stops everything); once per session
  bun run familiar stop
  bun run familiar status                  reflexes running, agent turns used
  bun run familiar look [--grid] [x y w h] save the screen, or a region enlarged, and print its path and size
  bun run familiar read x y w h            read the text in a region, with the exact box of each line
  bun run familiar mark x y w h <label>    draw a labelled box on the screen and print its id
  bun run familiar clear                   remove all marks and text
  bun run familiar say <text>              show text to the user on the screen
  bun run familiar click <id> [button]     click the center of a mark, and remove the mark
  bun run familiar type <text>             type text
  bun run familiar press <key>             press a key or a combination such as ctrl+s: ${Object.keys(KEY).join(' ')}
  bun run familiar reflex start <file>     run a reflex in the background and print its id
  bun run familiar reflex stop <id>
  bun run familiar replay <file> <recording>  run a reflex on a recording and print what it would do
  bun run familiar ask <goal>              give an agent a goal

To click something precisely:
  1. if it has text, read gives its exact box. Otherwise look --grid and use the grid labels
  2. mark a box around it, then look --grid at a region around the mark
  3. if the box is not on the target, clear and mark again until it is
  4. click the id of that mark
Marks show the user what you are doing, so label them with why.

To watch for something, do not keep looking. Write a reflex, one TypeScript file like this, importing only types:
  export const reflex = {
    rateHz: 1,                                                  // as low as the job allows
    regions: { population: { x: 10, y: 5, width: 80, height: 20 } }, // read these on every tick
    initialState: { lastAlertNs: 0 },
    // seen = { captureTimeNs, text: { population: '24/25' } }; text is '' when nothing was read
    tick: (seen, state) => ({ state, say: 'shown at once for free', wake: 'starts a new agent turn' }),
  }
Take time only from seen.captureTimeNs and keep everything else in state, so a replay behaves like the real run.
OCR can misread or return nothing, so never act on one bad value. Include say or wake only when needed, as wake costs money.
Every tick is recorded to the recording file printed on start. Test a change with replay before starting it again.
Your turn ends after you start a reflex. A wake starts your next turn with the same conversation.`
