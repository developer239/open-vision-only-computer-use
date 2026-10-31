import { onSnapshot } from '../../src/engine'

const MAGENTA = { r: 255, g: 0, b: 255, a: 255 }
const LAST_UPDATE = 10
let updates = 0

await onSnapshot(() => {
  updates += 1

  if (updates === LAST_UPDATE) {
    process.exit(0)
  }

  return { items: [{ type: 'rect', x: 100, y: 50, width: 20, height: 20, color: MAGENTA, isFilled: true }] }
})
