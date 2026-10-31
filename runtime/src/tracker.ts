import type { IDetectedObject, ITrackedObject } from './protocol'

const MIN_OVERLAP = 0.2
// About a second at the detection rate, long enough to survive a short occlusion.
const MAX_MISSED_UPDATES = 10

interface ITrack extends ITrackedObject {
  velocityX: number
  velocityY: number
  missedUpdates: number
}

interface IMatch {
  track: ITrack
  detection: IDetectedObject
  overlap: number
}

const overlapOf = (a: IDetectedObject, b: IDetectedObject): number => {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (width <= 0 || height <= 0) {
    return 0
  }

  const shared = width * height

  return shared / (a.width * a.height + b.width * b.height - shared)
}

// Gives each detected object an id that follows it between frames, by matching
// boxes against where each known object should be by now. Labels may change
// between frames, so they play no part in the match.
export const createTracker = (): ((detections: IDetectedObject[]) => ITrackedObject[]) => {
  let tracks: ITrack[] = []
  let nextId = 1

  return (detections) => {
    const predicted = tracks.map((track) => ({
      ...track,
      x: track.x + track.velocityX,
      y: track.y + track.velocityY,
    }))
    const candidates = predicted
      .flatMap((track): IMatch[] =>
        detections.map((detection) => ({ track, detection, overlap: overlapOf(track, detection) }))
      )
      .filter(({ overlap }) => overlap >= MIN_OVERLAP)
      // Older tracks win ties, so the same input always gives the same ids.
      .sort((a, b) => (a.overlap === b.overlap ? a.track.id - b.track.id : b.overlap - a.overlap))

    const matches = new Map<ITrack, IDetectedObject>()
    const taken = new Set<IDetectedObject>()

    for (const { track, detection } of candidates) {
      if (!matches.has(track) && !taken.has(detection)) {
        matches.set(track, detection)
        taken.add(detection)
      }
    }

    const results: ITrackedObject[] = []
    const updated: ITrack[] = []

    for (const track of predicted) {
      const detection = matches.get(track)

      if (detection) {
        const { id, x, y, velocityX, velocityY } = track
        // The prediction already holds the last velocity, so undo it to measure.
        const object = { ...detection, id }

        results.push(object)
        updated.push({
          ...object,
          velocityX: detection.x - (x - velocityX),
          velocityY: detection.y - (y - velocityY),
          missedUpdates: 0,
        })
      } else if (track.missedUpdates < MAX_MISSED_UPDATES) {
        updated.push({ ...track, missedUpdates: track.missedUpdates + 1 })
      }
    }

    for (const detection of detections) {
      if (!taken.has(detection)) {
        const object = { ...detection, id: nextId }

        nextId += 1
        results.push(object)
        updated.push({ ...object, velocityX: 0, velocityY: 0, missedUpdates: 0 })
      }
    }

    tracks = updated

    return results
  }
}
