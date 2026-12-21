import { build } from "vite"

import { dist, launcher, page, program } from "./bundles.ts"
import { currentChannel } from "./channel.ts"

await launcher()
await build(page())
await build(program("main.ts", "main", "es"))
await build(program("preload/index.ts", "preload", "cjs"))
console.log(`Built ${currentChannel.productName} in ${dist}`)
