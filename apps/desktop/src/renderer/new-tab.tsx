import { AGENT, TOOL_LABEL, type Agent, type OpenTab, type Settings, type Shell } from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { TabMark } from "./console-tabs.tsx"
import { folderName } from "./folder.ts"

interface NewTabProps {
  readonly settings: Settings
  readonly shells: readonly Shell[]
  /** Where a tab starts while the member has used no folder. */
  readonly start: string
  readonly open: (tab: OpenTab) => void
  /** The member asked for the list, so the keyboard goes there. */
  readonly focused: boolean
  readonly onFocus?: () => void
  /** A folder the member picked with Other folder…, chosen when the list opens again. */
  readonly picked?: string | undefined
  /** Opens the list again after the member picked a folder, because the system's window closed it. */
  readonly reopen?: (folder: string) => void
}

/** Where the new tab starts, the last folder first, and with what. Choosing an agent or a shell opens it at once. */
export function NewTab({ settings, shells, start: workbenchFolder, open, focused, onFocus, picked, reopen }: NewTabProps) {
  // Workbench's own folder is always first and chosen; the folders used before follow.
  const known = [workbenchFolder, ...settings.folders.filter(folder => folder !== workbenchFolder)]
  const [chosen, setChosen] = useState<string | undefined>(picked)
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
    if (other === undefined) return
    setChosen(other)
    reopen?.(other)
  }
  const start = (what: Pick<OpenTab, "agent" | "shell">) => open({ ...what, ...(folder !== undefined && { folder }) })
  const last = settings.selected?.agent ?? AGENT.claudeCode
  return <div className="new-tab" ref={list}>
    <fieldset>
      <legend>Folder</legend>
      {folders.map(path => <label key={path} title={path}>
        <input type="radio" name="folder" checked={path === folder} onChange={() => setChosen(path)} />
        <span><b>{folderName(path)}</b><small>{path}</small></span>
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
