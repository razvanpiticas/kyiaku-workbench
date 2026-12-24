import { SetupFailure } from "@workbench/programs"
import { expect, test } from "vitest"

import { UpdateFailure } from "../application/updates.ts"
import { PlainError, safeCause } from "./safe-cause.ts"

const full = Object.assign(new Error("ENOSPC: no space left on device, write 'C:\\Users\\member'"), { code: "ENOSPC" })

test.each([
  ["its own words", new PlainError("The new version didn't start in time"), "The new version didn't start in time"],
  ["the problem of an update", new UpdateFailure("space", "The update doesn't fit on the disk"), "The update doesn't fit on the disk"],
  ["the problem behind an update", new UpdateFailure("space", "The update couldn't be prepared", { cause: full }), "space (ENOSPC)"],
  ["a failed download", new SetupFailure("denied", "Workbench can't write to C:\\Users\\member.", "retry"), "denied"],
  ["a system error by its code", full, "ENOSPC"],
  ["anything else by its kind", new TypeError("C:\\Users\\member"), "TypeError"],
  ["what isn't an error", "C:\\Users\\member", "unknown"],
])("the log names %s without a path or account", (_kind, error, text) => {
  expect(safeCause(error)).toBe(text)
})
