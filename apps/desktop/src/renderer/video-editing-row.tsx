import type { ToolsState } from "@workbench/contracts"
import { useRef, useState } from "react"

import { fileSize } from "./file-size.ts"
import { FinishedPartsRow } from "./finished-parts-row.tsx"
import { PersonToolsRow } from "./person-tools-row.tsx"
import { Review } from "./review.tsx"

/** The dot each state shares with the other rows. */
const ROW_STATUS: Readonly<Record<ToolsState["status"], string>> = {
  NotInstalled: "missing",
  Downloading: "working",
  Checking: "working",
  Installed: "ready",
  NoRoom: "failed",
  Failed: "failed",
}

/** Versions are numbers with dots, so 1.10.0 is newer than 1.9.0. */
function hasUpdate({ installed, offered }: ToolsState): boolean {
  return installed !== null && offered.localeCompare(installed, "en", { numeric: true }) > 0
}

function stateText(tools: ToolsState): string {
  switch (tools.status) {
    case "NotInstalled": return "Not installed"
    case "Downloading": return `Downloading… ${Math.floor(tools.downloadedBytes / tools.downloadBytes * 100)}%`
    case "Checking": return "Checking…"
    case "Installed": return hasUpdate(tools) ? "Update available" : "Installed"
    case "NoRoom": return "Not enough room"
    case "Failed": return "Download failed"
  }
}

/** The programs that edit videos in Benevox, and what is kept of finished videos. Both belong to this computer, whatever agent is chosen. */
export function VideoEditingRow({ tools }: { tools: ToolsState }) {
  const remove = useRef<HTMLButtonElement>(null)
  const [asking, setAsking] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const { status, installed, installedBytes, downloadBytes, downloadedBytes, missingBytes, finishedParts } = tools
  const partsBytes = finishedParts?.bytes ?? 0
  const isBusy = status === "Downloading" || status === "Checking"
  const close = () => {
    setAsking(false)
    remove.current?.focus()
  }
  const answer = async () => {
    setAsking(false)
    setRefusal(undefined)
    setRemoving(true)
    const result = await window.workbench.removeVideoTools().finally(() => setRemoving(false))
    if (!result.ok) setRefusal(result.error.reason)
  }
  return <>
    <li className="row" data-tool="video-editing" data-status={ROW_STATUS[status]}>
      <strong>Video editing</strong>
      <span className="detail">{installed !== null && `${installed} · ${fileSize(installedBytes)}`}</span>
      <span className="state">{stateText(tools)}</span>
      <span className="action">
        <DownloadButton tools={tools} removing={removing} />
        {installed !== null && !isBusy && <button type="button" className="outlined" ref={remove} disabled={removing} onClick={() => setAsking(true)}>{removing ? "Removing…" : "Remove"}</button>}
      </span>
      {installed === null && !isBusy && <p className="needs">Opens, cuts and makes videos in Benevox. The download is {fileSize(downloadBytes)}.</p>}
      {isBusy && <progress aria-label="Video editing download" max={downloadBytes} value={downloadedBytes} />}
      {status === "Failed" && <p className="failure" role="alert">The download was interrupted. Nothing of it was left.</p>}
      {status === "NoRoom" && <p className="failure" role="alert">Video editing needs {fileSize(missingBytes)} more than this computer has free.</p>}
      {refusal !== undefined && <p className="failure" role="alert">{refusal}</p>}
      {asking && <Review id="remove-video-editing" question="Remove video editing?" close={close}>
        <p>It frees {fileSize(installedBytes + partsBytes)}. {partsBytes > 0 && "The finished parts of your videos go too. "}Your projects and your recordings stay. To edit again, you download it again.</p>
        <div className="choices">
          <button type="button" className="outlined" onClick={close}>Cancel</button>
          <button type="button" className="primary" onClick={() => void answer()}>Remove</button>
        </div>
      </Review>}
    </li>
    {finishedParts && <FinishedPartsRow parts={finishedParts} />}
    {tools.personBytes !== undefined && <PersonToolsRow bytes={tools.personBytes} />}
  </>
}

function DownloadButton({ tools, removing }: { tools: ToolsState, removing: boolean }) {
  const { status } = tools
  if (status === "Downloading" || status === "Checking") {
    return <button type="button" className="outlined" disabled={status === "Checking"} onClick={() => void window.workbench.stopVideoTools()}>Stop</button>
  }
  if (status === "Installed" && !hasUpdate(tools)) return null
  const label = status === "NotInstalled" ? "Install" : status === "Installed" ? "Update" : "Try again"
  return <button type="button" className="outlined" disabled={removing} onClick={() => void window.workbench.installVideoTools()}>{label}</button>
}
