import { parentPort } from "node:worker_threads"

import { serveSoundParts } from "@workbench/video-engine/serve"

/** A thread in which the engine mixes a part of a sound. In Workbench the engine's own program is started again for it. */
if (!parentPort) throw new Error("Only the video engine starts this")
serveSoundParts(parentPort)
