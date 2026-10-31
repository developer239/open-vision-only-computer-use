import { onSnapshot } from '../../src/engine'

const MAGENTA = { r: 255, g: 0, b: 255, a: 255 }

await onSnapshot(({ frameId }) => {
  if (frameId >= 10) {
    process.exit(0)
  }

  return { items: [{ type: 'rect', x: 100, y: 50, width: 20, height: 20, color: MAGENTA, isFilled: true }] }
})
