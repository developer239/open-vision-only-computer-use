import { decide, startLocalModel } from '../runtime/src/decide'
import { onSnapshot } from '../runtime/src/engine'
import type { Action, ITrackedObject } from '../runtime/src/protocol'

const YELLOW = { r: 255, g: 220, b: 0, a: 255 }
const TRANSLUCENT_YELLOW = { ...YELLOW, a: 60 }
const WHITE = { r: 255, g: 255, b: 255, a: 255 }

using model = await startLocalModel()

const describeScene = (objects: ITrackedObject[]): string =>
  objects
    .map(({ label, confidence }, index) => `object_${index}: ${label}, confidence ${confidence.toFixed(2)}`)
    .join('\n')

// Decisions take far longer than a frame, so the overlay keeps showing the last
// one and a new decision only starts after the previous one finished.
let targetId: number | undefined
let isDeciding = false
let hasNewTarget = false

const chooseTarget = async (objects: ITrackedObject[]): Promise<void> => {
  const options = Object.fromEntries(objects.map(({ id, label }) => [`object_${id}`, label]))
  const choice = await decide(model, {
    state: describeScene(objects),
    instructions: 'Pick the object that most looks like a vehicle a driver should watch out for.',
    options,
  })

  targetId = Number(choice.replace('object_', ''))
  hasNewTarget = true
  isDeciding = false
}

await onSnapshot(({ objects }) => {
  if (!isDeciding && objects.length > 0) {
    isDeciding = true
    void chooseTarget(objects)
  }

  // The box follows the object for as long as the tracker can see it.
  const target = objects.find(({ id }) => id === targetId)
  if (!target) {
    return { items: [] }
  }

  const { x, y, width, height, label } = target

  // Acting on every frame would take the mouse away from the person using it.
  const actions: Action[] = hasNewTarget ? [{ type: 'move-to', x: x + width / 2, y: y + height / 2 }] : []
  hasNewTarget = false

  return {
    items: [
      { type: 'rect', x, y, width, height, color: TRANSLUCENT_YELLOW, isFilled: true },
      { type: 'rect', x, y, width, height, color: YELLOW, isFilled: false },
      { type: 'text', x, y: y - 12, text: `watching: ${label}`, color: WHITE },
    ],
    actions,
  }
})
