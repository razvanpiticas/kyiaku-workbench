import { build } from "vite"

import { dist, EDITOR_PRELOAD, launcher, page, program, VIDEO_ENGINE } from "./bundles.ts"
import { currentChannel } from "./channel.ts"

await launcher()
await build(page())
await build(program("main.ts", "main", "es"))
await build(program(VIDEO_ENGINE.entry, VIDEO_ENGINE.folder, "es"))
await build(program("preload/index.ts", "preload", "cjs"))
await build(program(EDITOR_PRELOAD.entry, EDITOR_PRELOAD.folder, "cjs"))
console.log(`Built ${currentChannel.productName} in ${dist}`)
