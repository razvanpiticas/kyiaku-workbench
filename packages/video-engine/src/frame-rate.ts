/** Frame rates that people write short, as the pictures in so many seconds that they stand for. */
const EXACT: ReadonlyMap<number, ExactRate> = new Map([
  [23.976, { pictures: 24_000, seconds: 1001 }], [29.97, { pictures: 30_000, seconds: 1001 }], [59.94, { pictures: 60_000, seconds: 1001 }],
])

export interface ExactRate {
  readonly pictures: number
  readonly seconds: number
}

export function exactRate(frameRate: number): ExactRate {
  return EXACT.get(frameRate) ?? { pictures: frameRate, seconds: 1 }
}
