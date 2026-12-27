import { expect, test, vi } from "vitest"

import type { AgentTabs } from "../application/editor/agent-tabs.ts"
import { EditorComments } from "../application/editor/editor-comments.ts"
import { answerAgents } from "./editor-answers.ts"

const COMMENT = { projectId: "0199f0d0-0000-7000-8000-0000000000a1", commentId: "0199f0d0-0000-7000-8000-0000000000c1", number: 3 }

const PAGE = { isMainFrame: true, origin: "https://benevox.dev", isPressed: false, view: {} }

test("a new comment that the product has reaches whoever listens in Workbench, until they stop listening", async () => {
  const comments = new EditorComments()
  const heard = vi.fn()
  const stop = comments.hear(heard)
  const answers = answerAgents({} as AgentTabs, comments)
  const tell = () => answers["comments.written"](COMMENT, PAGE)
  expect(await tell()).toEqual({ ok: true, value: null })
  expect(heard.mock.calls).toEqual([[COMMENT]])
  stop()
  await tell()
  expect(heard).toHaveBeenCalledOnce()
})
