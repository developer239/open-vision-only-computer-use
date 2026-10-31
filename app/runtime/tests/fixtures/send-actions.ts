import { onSnapshot } from '../../src/engine'

const LAST_UPDATE = 3
const W_KEY = 0x1a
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
      { type: 'key-down', key: W_KEY },
      { type: 'key-up', key: W_KEY },
    ],
  }
})
