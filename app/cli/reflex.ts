import type { IRegion } from '../runtime/src/protocol'

// What a reflex sees on one tick. Time comes from here and not from the clock,
// so a recording replays exactly as it ran.
export interface ISeen {
  captureTimeNs: number
  text: Record<string, string>
}

export interface IReflexResult<TState> {
  state: TState
  // Shown to the user at once, at no cost. An empty string removes the text.
  say?: string
  // Starts an agent turn with this message, which costs a cloud call.
  wake?: string
}

// A small script an agent writes to watch something it cannot afford to look at.
// Ticks never overlap, and a tick that throws ends the reflex and wakes the agent.
export interface IReflex<TState = unknown> {
  rateHz: number
  regions: Record<string, IRegion>
  initialState: TState
  tick: (seen: ISeen, state: TState) => IReflexResult<TState>
}

export const loadReflex = async (path: string): Promise<IReflex> => {
  const { reflex } = (await import(path)) as { reflex?: Partial<IReflex> }

  if (!reflex?.regions || !reflex.tick || !reflex.rateHz) {
    throw new Error(`${path} must export const reflex = { rateHz, regions, initialState, tick }`)
  }

  return reflex as IReflex
}
