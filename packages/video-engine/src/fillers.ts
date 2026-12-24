/**
 * Whisper leaves "um" and "uh" out, because the texts it learned from do. A text before every half minute that is full
 * of them makes it write them down where they are said.
 */
export const FILLER_PROMPT = "So, uh, this is, uh, the first one, um, and, uh, it shows, uh, what we, uh, talked about. Um, uh, and then the, uh, the next one is, um, hmm, a bit, er, longer, uh, but, uh, okay."
