import { KEY } from '../shared/protocol'

export const HELP = `See and use this computer through the screen. Coordinates are screen points.
Run each command by itself, exactly as written here, without && or ; or pipes. Other shell commands are not available.

  computer-use start [--allow-input] [--listen]  start the engine (F12 stops everything); once per session
  computer-use stop
  computer-use log                     follow what the agent is thinking and doing
  computer-use status                  reflexes running, text shown to the user, agent turns used
  computer-use look [--grid] [x y w h] save the screen, or a region enlarged, and print its path and size
  computer-use read x y w h            read the text in a region, with the exact box of each line
  computer-use mark x y w h <label>    draw a labelled box that follows its object, and print its id
  computer-use clear                   remove all marks; the user still sees them for a moment
  computer-use say <text>              add text for the user on the screen, up to 3 at a time for 45 seconds; say "" removes yours
  computer-use write x y <text>        put text at a place on the screen until erased, and print its id; each letter is 16 points wide and 16 high, so subtract the width to place it on the right, and look gives the screen size
  computer-use erase <id>              remove written text
  computer-use click <id> [button]     click the center of a mark, and remove the mark
  computer-use tap [--right] x y w h <label>  click a place you already trust, in one step; the user sees it
  computer-use type <text>             type text
  computer-use press <key> [count]     press a key or a combination such as ctrl+s, count times in one command: ${Object.keys(KEY).join(' ')}
  computer-use wait <seconds>          wait for something on screen to finish
  computer-use monitor <name> x y w h  keep reading a region; every command then also prints it
  computer-use monitor <name> stop
  computer-use reflex start <file>     run a reflex in the background and print its id
  computer-use reflex stop <id>
  computer-use replay <file> <recording>  run a reflex on a recording and print what it would do
  computer-use ask <goal>              give an agent a goal
  computer-use listen on|off           hear everything said in the room and pick out what is for you, or only what is said while the listen hotkey is held

To click something precisely:
  1. if it has text, read gives its exact box. Otherwise look --grid and use the grid labels
  2. mark a box around it, then look --grid at a region around the mark
  3. if the box is not on the target, clear and mark again until it is
  4. click the id of that mark
Marks show the user what you are doing, so label them with why. Several marks can be up at once, and a reflex's text is its own, so yours never replaces it.

Set up monitors first for anything you will check repeatedly, such as resources or a counter. Every command you run then prints each monitor's text, its box and how many seconds old it is, once a second, so do not run read or look just to check a value. The box tells you where to click: mark it and click. A high age means it could not be read lately.

Remember what you learn, so you never have to find it twice. Menus and buttons usually stay put, so keep memory/<app>.md, one file per app or game. If it exists, Read it before anything else. Write to it as you confirm things: the screen size, places as x y w h, sequences that worked ("villager, then build at x y, then house at x y"), hotkeys, and mistakes to avoid. Use tap for a remembered place without marking or looking, and check the result afterwards. If a remembered place turns out wrong, fix the file. Things that move, like units, do not belong there.

Marks follow what they are on, on their own, and click uses where the object is now. Every command prints each mark's current box, and isLost when its object has gone. Put a tight box on the object itself, as background inside it gets followed too, and give each of several objects its own mark. Do not mark again to update a position, and clear marks you no longer need, because they keep the screen being captured.

To watch for something, do not keep looking. Write a reflex, one TypeScript file like this, importing only types:
  export const reflex = {
    rateHz: 1,                                                  // as low as the job allows
    regions: { population: { x: 10, y: 5, width: 80, height: 20 } }, // read these on every tick
    initialState: { lastAlertNs: 0 },
    // seen = { captureTimeNs, text: { population: '24/25' } }; text is '' when nothing was read
    tick: (seen, state) => ({ state, say: 'shown at once for free', wake: 'starts a new agent turn' }),
  }
Take time only from seen.captureTimeNs and keep everything else in state, so a replay behaves like the real run.
OCR can misread or return nothing, and can miss text in a tight crop, so give a region some margin and never act on one bad value. Include say or wake only when needed, as wake costs money.
Every tick is recorded to the recording file printed on start. Test a change with replay before starting it again.
Your turn ends after you start a reflex. A wake starts your next turn with the same conversation.`
