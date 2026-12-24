/**
 * How every program opens a recording. What it holds decides which reader ffmpeg takes, so a file that only calls itself a
 * video, such as a playlist, could otherwise name other files and addresses to open.
 */
const ONLY_RECORDINGS = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska"]

export function opened(path: string): string[] {
  return [...ONLY_RECORDINGS, "-i", path]
}
