// Stands in for Python and Git. Python answers for a last30days engine whose file holds its answers.
import { appendFileSync, readFileSync } from "node:fs"

const [calls, program, ...rest] = process.argv.slice(2)
const args = program === "python" ? rest.slice(1) : rest
appendFileSync(calls, `${program} ${args.join(" ")}\n`)

if (program === "git") {
  // The folder holds the commit it was made from.
  if (args.join(" ") !== "rev-parse HEAD") process.exit(64)
  process.stdout.write(`${readFileSync("COMMIT", "utf8")}\n`)
} else if (args[0] === "--version") {
  process.stdout.write(`Python ${rest[0]}\n`)
} else {
  const { options, preflight } = JSON.parse(readFileSync(args[0], "utf8"))
  if (args[1] === "--help") process.stdout.write(`usage: last30days.py [-h] ${options.map(option => `[${option}]`).join(" ")}\n`)
  else if (args[1] === "--preflight") process.exitCode = preflight
  // Anything else would be research.
  else process.exitCode = 64
}
