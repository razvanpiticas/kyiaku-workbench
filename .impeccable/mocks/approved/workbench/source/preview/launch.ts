import type { VideoCard } from "@/lib/features/studio/videos/videos-types"
import type { ProductionState } from "@/lib/config/studio-production-states"

export const PRODUCTS = ["Mentat", "Fuseki", "Benevox"] as const
export type Product = typeof PRODUCTS[number]
export const STATES = ["Ready", "Empty", "Loading", "Failed", "Missing", "Long list"] as const
export type Scenario = typeof STATES[number]
export type Decision = "pending" | "draft" | "published"
export type Agent = "Codex" | "Claude Code"

export interface SiteView {
  product: Product
  scenario: Scenario
  decision: Decision
  reveal: number
  inspect: boolean
}

export const TARGET = "video-2"
export const CHANNEL = "Kyiaku"
export const PERSON = "Alex Morgan"
export const SOURCES = {
  Mentat: { project:"Workbench", page:"Customer segments", title:"Solo developers launching their first SaaS", summary:"Reach founders preparing to show their first product to paying customers." },
  Fuseki: { project:"Workbench", page:"Release notes", title:"First launch setup", summary:"Open Workbench, sign in and start a session with an agent. The agent can show its changes on the connected sites." }
}

const examples: [string, ProductionState][] = [
  ["A better first run for new members", "Editing"],
  ["From first build to first customer", "Upload"],
  ["What to ask in a customer interview", "Scripting"],
  ["Turn field notes into a backlog", "Filming"],
  ["How we plan a week of releases", "Title"],
  ["One agent across three products", "Editing"],
  ["Building the Workbench installer", "Thumbnail"],
  ["The cost of a cold start", "Ideation"],
  ["Finding a niche in a crowded market", "Scripting"],
  ["Our first month of developer interviews", "Intro"],
  ["A walkthrough of Mentat", "Filming"],
  ["Shipping a desktop app in public", "Ideation"]
]

function video(title:string, state:ProductionState, i:number):VideoCard {
  return {
    id:"video-"+i, displayTitle:title, logLine:title, channelId:"main", channelTitle:CHANNEL, version:3,
    updatedAtUtc:new Date(Date.UTC(2026,11,18-Math.floor((i-1)/2),12)).toISOString(),
    state, youTubeVideoId:null, winningThumbnailUrl:null, publishedAtUtc:null, nextState:null, forwardMoveBlocker:null
  }
}

export const VIDEOS = examples.map(([title,state],index) => video(title,state,index+1))
function target() {
  const match = VIDEOS.find(v=>v.id===TARGET)
  if (!match) throw Error("The video sample must include the launch draft.")
  return match
}
export const DRAFT = target()
export function rowsFor({scenario, decision}:SiteView) {
  if (scenario==="Empty") return []
  const rows = VIDEOS.filter(row=>scenario!=="Missing" || row.id!==TARGET).map(row=>
    row.id===TARGET && decision==="published" ? {...row, state:"InAnalysis" as const, publishedAtUtc:row.updatedAtUtc} : row)
  if (scenario==="Long list") {
    for(let i=rows.length+1;i<=4000;i++) rows.push(video("Weekly development log "+i,"Ideation",i))
  }
  return rows
}

export interface SiteBridge {
  render: (view: SiteView, retry:()=>void) => void
}

declare global {
  interface Window { previewSite?: SiteBridge }
}
