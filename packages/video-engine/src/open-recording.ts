/** The readers that ffmpeg may take for each kind of file that it opens by its path. */
const READERS = { Recording: "mov,matroska", Sound: "mp3,wav,mov,ogg,flac" } as const

/**
 * How every program opens a file of the founder. What it holds decides which reader ffmpeg takes, so a file that only calls
 * itself a video or a song, such as a playlist, could otherwise name other files and addresses to open.
 */
export function opened(path: string, kind: keyof typeof READERS = "Recording"): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", READERS[kind], "-i", path]
}
