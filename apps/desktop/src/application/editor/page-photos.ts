import type { Result } from "@workbench/contracts"

/** What is wanted of a page: from which line on, and in light or in dark. */
export interface WantedPhoto {
  readonly url: string
  readonly isDark: boolean
  readonly fromPx: number
}

/** A public page as somebody without a sign-in sees it. */
export interface PagePhoto {
  readonly title: string
  /** Where the page led in the end. */
  readonly url: string
  readonly widthPx: number
  /** How high the whole page is. */
  readonly heightPx: number
  /** The first line that isn't on a picture; null once the page is over. */
  readonly nextPx: number | null
  /** One under the other, from the asked line on. */
  readonly jpegs: readonly Uint8Array[]
}

/** Draws public pages in a window that nobody sees and that knows nothing of the member. */
export interface PagePhotos {
  take(wanted: WantedPhoto, signal: AbortSignal): Promise<Result<PagePhoto>>
}
