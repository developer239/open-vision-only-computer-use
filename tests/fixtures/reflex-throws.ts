import type { IReflex } from '../../app/reflex/reflex'

export const reflex: IReflex<null> = {
  rateHz: 20,
  regions: { counter: { x: 0, y: 0, width: 100, height: 50 } },
  initialState: null,
  tick: () => {
    throw new Error('this reflex is broken')
  },
}
