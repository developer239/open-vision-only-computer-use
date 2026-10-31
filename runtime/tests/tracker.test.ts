import { describe, expect, test } from 'bun:test'
import type { IDetectedObject, ITrackedObject } from '../src/protocol'
import { createTracker } from '../src/tracker'

type Track = ReturnType<typeof createTracker>

const boxAt = (x: number, y = 0, label = 'car'): IDetectedObject => ({
  label,
  confidence: 0.9,
  x,
  y,
  width: 100,
  height: 100,
})

const idsOf = (objects: ITrackedObject[]): number[] => objects.map(({ id }) => id)

// Long enough for the tracker to show the objects to scripts.
const confirm = (track: Track, detections: IDetectedObject[]): ITrackedObject[] => {
  track(detections)
  track(detections)

  return track(detections)
}

describe('[runtime] Tracker', () => {
  test('should hide an object until it has lasted three updates', () => {
    // Arrange
    const track = createTracker()

    // Act
    const updates = [track([boxAt(0)]), track([boxAt(0)]), track([boxAt(0)])]

    // Assert
    expect(updates).toStrictEqual([[], [], [{ ...boxAt(0), id: 1 }]])
  })

  test('should never show a box that flickers', () => {
    // Arrange
    const track = createTracker()

    // Act
    const updates = [track([boxAt(0)]), track([]), track([boxAt(0)]), track([boxAt(0)]), track([])]

    // Assert
    expect(updates).toStrictEqual([[], [], [], [], []])
  })

  test('should keep the id of an object that moves', () => {
    // Arrange
    const track = createTracker()
    const [first] = confirm(track, [boxAt(0)])

    // Act
    const [second] = track([boxAt(30)])

    // Assert
    expect(second).toStrictEqual({ ...boxAt(30), id: first!.id })
  })

  test('should give each new object its own id', () => {
    // Arrange
    const track = createTracker()

    // Act
    const objects = confirm(track, [boxAt(0), boxAt(500)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([1, 2])
  })

  test('should keep the id when the label changes', () => {
    // Arrange
    const track = createTracker()
    confirm(track, [boxAt(0, 0, 'car')])

    // Act
    const objects = track([boxAt(0, 0, 'truck')])

    // Assert
    expect(objects).toStrictEqual([{ ...boxAt(0, 0, 'truck'), id: 1 }])
  })

  test('should follow fast objects that no longer overlap their last box', () => {
    // Arrange
    const track = createTracker()
    track([boxAt(0)])
    track([boxAt(60)])
    track([boxAt(120)])

    // Act - too little overlap with the box at 120, but close to where it should be
    const objects = track([boxAt(190)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([1])
  })

  test('should not swap the ids of two objects that stay in place', () => {
    // Arrange
    const track = createTracker()
    confirm(track, [boxAt(0), boxAt(500)])

    // Act - the detector reports them in the opposite order
    const objects = track([boxAt(500), boxAt(0)])

    // Assert
    expect(objects).toStrictEqual([
      { ...boxAt(0), id: 1 },
      { ...boxAt(500), id: 2 },
    ])
  })

  test('should show a known object again right after a short occlusion', () => {
    // Arrange
    const track = createTracker()
    confirm(track, [boxAt(0)])
    track([])
    track([])

    // Act
    const objects = track([boxAt(0)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([1])
  })

  test('should forget an object that stays gone', () => {
    // Arrange
    const track = createTracker()
    confirm(track, [boxAt(0)])

    for (let update = 0; update < 11; update += 1) {
      track([])
    }

    // Act
    const objects = confirm(track, [boxAt(0)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([2])
  })
})
