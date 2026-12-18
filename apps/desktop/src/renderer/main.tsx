import "./theme.css"
import "./setup.css"

import { createRoot } from "react-dom/client"

import { App } from "./app.tsx"

const root = document.getElementById("app")
if (!root) throw new Error("The page has no app element")
createRoot(root).render(<App />)
