import type { SoundPlace } from "./jobs.ts"

/** The readers that ffmpeg may take for each kind of file that it opens by its path. */
const READERS: Readonly<Record<SoundPlace["kind"], string>> = { Recording: "mov,matroska", Sound: "mp3,wav,mov,ogg,flac" }

/**
 * How every program opens a file of the founder. What it holds decides which reader ffmpeg takes, so a file that only calls
 * itself a video or a song, such as a playlist, could otherwise name other files and addresses to open.
 */
export function opened(path: string, kind: SoundPlace["kind"] = "Recording"): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", READERS[kind], "-i", path]
}

/** Begins a file that is opened next at a moment of its own time. ffmpeg would count from the file's first one, and not every recording begins at 0. */
export function seekTo(atS: number): string[] {
  return ["-seek_timestamp", "1", "-ss", String(atS)]
}
