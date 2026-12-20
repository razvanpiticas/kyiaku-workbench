import type { Update, UpdateEvent } from "@workbench/contracts"
import { RotateCw } from "lucide-react"

import type { Restarting } from "./leaving.tsx"

function statusText(update: Update): string {
  switch (update.status) {
    case "checking": return "Checking…"
    case "current": return "Up to date"
    case "unchecked": return "Not checked"
    case "downloading": return update.progress === undefined ? "Downloading…" : `Downloading… ${Math.round(update.progress * 100)}%`
    case "ready": return "Ready to install"
    case "failed": return "Update failed"
  }
}

/** Says on every page that a restart or a retry is needed. Everything else about updates stays in Settings. */
export function UpdateNotice({ event, restarting }: { event: UpdateEvent | undefined, restarting: Restarting }) {
  const update = event?.update
  if (update?.status !== "ready" && update?.status !== "failed") return <div className="update" role="status" />
  const text = update.status === "failed" ? "Update failed" : `${update.version} is ready`
  return <div className="update" role="status" title={text}>
    <span>{text}</span>
    <UpdateAction update={update} restarting={restarting} icon />
  </div>
}

/** The running version, and what happens to the next one. */
export function UpdateRow({ event, restarting }: { event: UpdateEvent, restarting: Restarting }) {
  const { version, update } = event
  return <li className="row" data-tool="workbench" data-status={update && ROW_STATUS[update.status]}>
    <strong>Workbench</strong>
    <span className="detail">{version}{update && "version" in update && update.version !== undefined && ` · ${update.version} next`}</span>
    <span className="state">{update ? statusText(update) : "Installed"}</span>
    <span className="action">{update && <UpdateAction update={update} restarting={restarting} />}</span>
    {update?.status === "downloading" && <progress aria-label="Workbench update progress" max={1} value={update.progress} />}
    {update?.status === "failed" && <p className="failure">{update.failure.reason}</p>}
    {update?.status === "unchecked" && <p className="failure">The release list couldn’t be reached.</p>}
  </li>
}

/** The dot each state shares with the other tools. */
const ROW_STATUS: Readonly<Record<Update["status"], string>> = {
  checking: "checking",
  current: "ready",
  unchecked: "checking",
  downloading: "working",
  ready: "installed",
  failed: "failed",
}

function UpdateAction({ update, restarting, icon = false }: { update: Update, restarting: Restarting, icon?: boolean }) {
  switch (update.status) {
    case "ready":
      return <button type="button" className="outlined" disabled={restarting.pending} onClick={restarting.request}>
        {icon && <RotateCw />}{restarting.pending ? "Restarting…" : "Restart"}
      </button>
    case "failed":
    case "unchecked":
      return <button type="button" className="outlined" onClick={() => void window.workbench.retryUpdate()}>{icon && <RotateCw />}Retry</button>
    default:
      return null
  }
}
