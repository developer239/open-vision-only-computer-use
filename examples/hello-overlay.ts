import { onSnapshot } from '../runtime/src/engine'

const GREEN = { r: 0, g: 255, b: 120, a: 255 }
const TRANSLUCENT_GREEN = { ...GREEN, a: 70 }
const FRAMES_PER_SWEEP = 240
const SWEEP_WIDTH = 500

await onSnapshot(({ frameId }) => {
  const x = 200 + ((frameId % FRAMES_PER_SWEEP) / FRAMES_PER_SWEEP) * SWEEP_WIDTH

  return {
    items: [
      { type: 'rect', x, y: 200, width: 160, height: 90, color: TRANSLUCENT_GREEN, isFilled: true },
      { type: 'rect', x, y: 200, width: 160, height: 90, color: GREEN, isFilled: false },
      { type: 'text', x, y: 186, text: `familiar frame ${frameId}`, color: GREEN },
    ],
  }
})
