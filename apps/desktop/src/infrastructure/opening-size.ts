interface Size { width: number, height: number }

const SMALLEST: Size = { width: 1440, height: 900 }
const SHARE = 0.85
const SHAPE = 16 / 10

/** How big the window opens: most of the screen's height, in the shape of an ordinary screen, so that a very wide one isn't filled from side to side. */
export function openingSize(screen: Size): Size {
  const height = Math.max(SMALLEST.height, Math.round(screen.height * SHARE))
  const width = Math.max(SMALLEST.width, Math.round(Math.min(screen.width * SHARE, height * SHAPE)))
  return { width, height }
}
