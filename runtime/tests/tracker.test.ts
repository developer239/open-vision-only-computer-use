import { describe, expect, test } from 'bun:test'
import type { IDetectedObject } from '../src/protocol'
import { createTracker } from '../src/tracker'

const boxAt = (x: number, y = 0, label = 'car'): IDetectedObject => ({
  label,
  confidence: 0.9,
  x,
  y,
  width: 100,
  height: 100,
})

const idsOf = (objects: { id: number }[]): number[] => objects.map(({ id }) => id)

describe('[runtime] Tracker', () => {
  test('should keep the id of an object that moves', () => {
    // Arrange
    const track = createTracker()
    const [first] = track([boxAt(0)])

    // Act
    const [second] = track([boxAt(30)])

    // Assert
    expect(second).toStrictEqual({ ...boxAt(30), id: first!.id })
  })

  test('should give each new object its own id', () => {
    // Arrange
    const track = createTracker()

    // Act
    const objects = track([boxAt(0), boxAt(500)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([1, 2])
  })

  test('should keep the id when the label changes', () => {
    // Arrange
    const track = createTracker()
    track([boxAt(0, 0, 'car')])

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

    // Act - too little overlap with the box at 60, but close to where it should be
    const objects = track([boxAt(130)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([1])
  })

  test('should not swap the ids of two objects that stay in place', () => {
    // Arrange
    const track = createTracker()
    track([boxAt(0), boxAt(500)])

    // Act - the detector reports them in the opposite order
    const objects = track([boxAt(500), boxAt(0)])

    // Assert
    expect(objects).toStrictEqual([
      { ...boxAt(0), id: 1 },
      { ...boxAt(500), id: 2 },
    ])
  })

  test('should recover the id after a short occlusion', () => {
    // Arrange
    const track = createTracker()
    track([boxAt(0)])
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
    track([boxAt(0)])

    for (let update = 0; update < 11; update += 1) {
      track([])
    }

    // Act
    const objects = track([boxAt(0)])

    // Assert
    expect(idsOf(objects)).toStrictEqual([2])
  })
})
