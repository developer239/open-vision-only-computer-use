import { onSnapshot } from '../../src/engine'

const NOT_FOUND = 3
const MAX_UPDATES = 10
let updates = 0

await onSnapshot(({ objects }) => {
  updates += 1

  if (objects.some(({ label }) => label === 'car')) {
    process.exit(0)
  }

  if (updates === MAX_UPDATES) {
    process.exit(NOT_FOUND)
  }

  return { items: [] }
})
