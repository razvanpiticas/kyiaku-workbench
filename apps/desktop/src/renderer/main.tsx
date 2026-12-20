import "@xterm/xterm/css/xterm.css"
import "./theme.css"
import "./setup.css"

import { createRoot } from "react-dom/client"

import { App } from "./app.tsx"
import { ignoreStrayPresses } from "./stray-press.ts"

const root = document.getElementById("app")
if (!root) throw new Error("The page has no app element")
// A terminal measures its letters once, so its font has to be there first. Without it the next font is used.
await Promise.allSettled(["400 16px JetBrains", "500 16px JetBrains"].map(font => document.fonts.load(font)))
ignoreStrayPresses(window)
createRoot(root).render(<App />)
