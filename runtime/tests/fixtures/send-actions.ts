import { onSnapshot } from '../../src/engine'
import { KEY } from '../../src/protocol'

await onSnapshot(({ frameId }) => {
  if (frameId >= 3) {
    process.exit(0)
  }

  if (frameId > 0) {
    return { items: [] }
  }

  return {
    items: [],
    actions: [
      { type: 'move-to', x: 10, y: 20 },
      { type: 'key-down', key: KEY.W },
      { type: 'key-up', key: KEY.W },
    ],
  }
})
