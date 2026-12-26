import { availableParallelism } from "node:os"

/** How many parts of a film's sound are made at once. More are no faster: two threads share one core, and each part has an encoder and its readers beside it. The pictures are made meanwhile. */
export const SOUND_PARTS_AT_ONCE = Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2)))
