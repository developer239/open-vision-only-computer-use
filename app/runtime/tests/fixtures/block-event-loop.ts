import { onSnapshot } from '../../src/engine'

const STALL_MS = 500
const sleeper = new Int32Array(new SharedArrayBuffer(4))
let seen = 0

await onSnapshot(() => {
  seen += 1

  if (seen === 2) {
    Atomics.wait(sleeper, 0, 0, STALL_MS)
  }

  if (seen === 4) {
    process.exit(0)
  }

  return { items: [] }
})
