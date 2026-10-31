import { onSnapshot } from '../runtime/src/engine'
import type { DrawItem } from '../runtime/src/protocol'

const GREEN = { r: 0, g: 255, b: 120, a: 255 }
const LABEL_OFFSET = 12

await onSnapshot(({ objects }) => ({
  items: objects.flatMap(({ id, label, confidence, x, y, width, height }): DrawItem[] => [
    { type: 'rect', x, y, width, height, color: GREEN, isFilled: false },
    { type: 'text', x, y: y - LABEL_OFFSET, text: `#${id} ${label} ${confidence.toFixed(2)}`, color: GREEN },
  ]),
}))
