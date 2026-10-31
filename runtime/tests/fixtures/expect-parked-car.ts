import { onSnapshot } from '../../src/engine'

const NOT_FOUND = 3

await onSnapshot(({ objects }) => {
  const car = objects.find(({ label }) => label === 'car')

  process.exit(car ? 0 : NOT_FOUND)
})
