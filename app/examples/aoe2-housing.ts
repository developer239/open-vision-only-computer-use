import type { IReflex } from '../cli/reflex'

// Set by whoever starts this: where the population counter sits on this screen.
const POPULATION_REGION = { x: 300, y: 0, width: 120, height: 30 }
const HOUSING_MARGIN = 2
const POPULATION_LIMIT = 200
const POPULATION_PATTERN = /^(?<population>\d{1,3})\/(?<capacity>\d{1,3})$/u
const READS_TO_TRUST = 2
const FAILED_READS_TO_WARN = 30
const CANNOT_READ = 'I cannot read the population counter'

interface IState {
  lastRead: string
  matchingReads: number
  failedReads: number
  isWarning: boolean
}

export const reflex: IReflex<IState> = {
  rateHz: 1,
  regions: { population: POPULATION_REGION },
  initialState: { lastRead: '', matchingReads: 0, failedReads: 0, isWarning: false },
  tick: ({ text }, state) => {
    const read = (text.population ?? '').replaceAll(/\s/gu, '')
    const match = POPULATION_PATTERN.exec(read)

    // A misread is simply skipped, so that one bad frame can neither warn nor clear.
    const population = Number(match?.groups?.population)
    const capacity = Number(match?.groups?.capacity)

    // Clipped text can look valid: 120/155 cut off at the edge of the region reads 120/15.
    if (!match || population > capacity) {
      const failedReads = state.failedReads + 1
      const nextState = { ...state, failedReads }

      // A watcher that has gone blind must say so, or silence would read as all clear.
      return failedReads === FAILED_READS_TO_WARN ? { state: nextState, say: CANNOT_READ } : { state: nextState }
    }

    const matchingReads = read === state.lastRead ? state.matchingReads + 1 : 1
    const nextState = { ...state, lastRead: read, matchingReads, failedReads: 0 }

    if (matchingReads < READS_TO_TRUST) {
      return { state: nextState }
    }

    const isHoused = capacity < POPULATION_LIMIT && capacity - population <= HOUSING_MARGIN

    if (isHoused && !state.isWarning) {
      return { state: { ...nextState, isWarning: true }, say: `Build a house: population ${read}` }
    }

    if (!isHoused && state.isWarning) {
      return { state: { ...nextState, isWarning: false }, say: '' }
    }

    return { state: nextState }
  },
}
