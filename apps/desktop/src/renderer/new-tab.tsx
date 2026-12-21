import { AGENT, TOOL_LABEL, type Agent, type OpenTab, type Settings, type Shell } from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { TabMark } from "./console-tabs.tsx"
import { folderName, parentOf } from "./folder.ts"

interface NewTabProps {
  readonly settings: Settings
  readonly shells: readonly Shell[]
  readonly home: string
  readonly open: (tab: OpenTab) => void
  /** The member asked for the list, so the keyboard goes there. */
  readonly focused: boolean
  readonly onFocus?: () => void
}

/** Where the new tab starts, the last folder first, and with what. Choosing an agent or a shell opens it at once. */
export function NewTab({ settings, shells, home, open, focused, onFocus }: NewTabProps) {
  const known = settings.folders.length > 0 ? settings.folders : [home]
  const [chosen, setChosen] = useState<string>()
  const folder = chosen ?? known[0]
  const folders = folder === undefined || known.includes(folder) ? known : [folder, ...known]
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focused) return
    list.current?.querySelector<HTMLElement>("[data-first]")?.focus()
    onFocus?.()
  }, [focused, onFocus])
  const choose = async () => {
    const other = await window.workbench.chooseFolder()
    if (other !== undefined) setChosen(other)
  }
  const start = (what: Pick<OpenTab, "agent" | "shell">) => open({ ...what, ...(folder !== undefined && { folder }) })
  const last = settings.selected?.agent ?? AGENT.claudeCode
  return <div className="new-tab" ref={list}>
    <fieldset>
      <legend>Folder</legend>
      {folders.map(path => <label key={path} title={path}>
        <input type="radio" name="folder" checked={path === folder} onChange={() => setChosen(path)} />
        <span><b>{folderName(path, home)}</b><small>{parentOf(path)}</small></span>
      </label>)}
      <button type="button" onClick={() => void choose()}>Other folder…</button>
    </fieldset>
    <div role="group" aria-label="Open with">
      {Object.values(AGENT).map((agent: Agent) =>
        <button key={agent} type="button" data-first={agent === last || undefined} onClick={() => start({ agent })}><TabMark agent={agent} />{TOOL_LABEL[agent]}</button>)}
      <hr />
      {shells.map(({ id, label, connects }) =>
        <button key={id} type="button" onClick={() => start({ shell: id })}>
          <TabMark agent={undefined} /><span>{label}</span>{!connects && <small>Agents there aren’t connected</small>}
        </button>)}
    </div>
  </div>
}
