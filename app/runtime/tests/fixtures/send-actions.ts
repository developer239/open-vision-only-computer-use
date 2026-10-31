import { onSnapshot } from '../../src/engine'
import { KEY } from '../../src/protocol'

const LAST_UPDATE = 3
let updates = 0

await onSnapshot(() => {
  updates += 1

  if (updates === LAST_UPDATE) {
    process.exit(0)
  }

  if (updates > 1) {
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
