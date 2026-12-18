import { useState, useMemo, useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"
import { ArrowLeft, ChevronDown, ChevronRight, Moon, PanelLeft, Sun } from "lucide-react"
import { VideoTable } from "@/components/studio/videos/video-table"
import { VideoFilters } from "@/components/studio/videos/video-filters"
import { StudioPageHeader } from "@/components/studio/shared/studio-page-header"
import { StateBadge } from "@/components/studio/shared/state-badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { studioVideoRoute } from "@/lib/config/studio-routes"
import { PRODUCTION_STATES, PRODUCTION_STATE_LABELS } from "@/lib/config/studio-production-states"
import type { VideosFilters, VideoCard } from "@/lib/features/studio/videos/videos-types"
import { OpenVideo } from "./link"
import { CHANNEL, DRAFT, PERSON, rowsFor, SOURCES, TARGET, type SiteView } from "./launch"

const PAGE_SIZE = 12
const defaults: VideosFilters = {view:"table",search:"",channelId:null,state:null}
type Props = { view: SiteView, retry:()=>void }

function Site({view, retry}:Props) {
  const [menu,setMenu] = useState<"account"|"site"|null>(null)
  const [theme,setTheme] = useState("dark")
  const [detail,setDetail] = useState<VideoCard | null>(null)
  const [adding,setAdding] = useState(false)
  const [extra,setExtra] = useState<VideoCard[]>([])
  const [filters,setFilters] = useState(defaults)
  const [formKey,setFormKey] = useState(0)
  const [page,setPage] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const [error,setError] = useState("")
  const rows = useMemo(()=>[...extra,...rowsFor(view)],[extra,view])
  const matching = rows.filter(r=>(!filters.state || r.state===filters.state) &&
    (!filters.channelId || r.channelId===filters.channelId) &&
    r.displayTitle.toLowerCase().includes(filters.search.toLowerCase().trim()))
  const visible = matching.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE)
  const channels = [{id:"main",title:CHANNEL,version:1,isConnected:true,externalChannelId:null,handle:null,currentNiche:null,videoCount:rows.length}]
  const source = view.product==="Benevox" ? null : SOURCES[view.product]
  function reset(){
    setFormKey(k=>k+1)
    setMenu(null)
    setDetail(null)
    setAdding(false)
    setError("")
    setFilters(defaults)
    setPage(0)
    window.scrollTo(0,0)
  }
  useEffect(()=>{
    reset()
    if(view.inspect) setDetail(DRAFT)
  },[view.reveal,view.inspect])
  useEffect(()=>{
    document.documentElement.className = theme
    document.documentElement.style.colorScheme = theme
  },[theme])
  useEffect(()=>{
    const close = (e:KeyboardEvent)=>{if(e.key==="Escape") setMenu(null)}
    window.addEventListener("keydown",close)
    return ()=>window.removeEventListener("keydown",close)
  },[])
  function open(href:string){
    const row = rows.find(row=>studioVideoRoute(row.id)===href)
    if(!row) throw Error("The requested video is missing.")
    setDetail(row)
    window.scrollTo(0,0)
  }
  function changePage(next:number){
    setPage(next)
    window.scrollTo(0,0)
  }
  const problem = view.scenario==="Failed" || view.scenario==="Loading"
  const title = source ? source.page : "Videos"
  const selection = rows.find(v=>v.id===detail?.id)
  return <div onClick={()=>setMenu(null)}>
    <header className="sticky top-0 z-10 flex h-16 items-center justify-between border-b bg-background px-4">
      <div className="flex items-center gap-2">
        <Button size="icon-sm" variant="ghost" aria-label="Site navigation" onClick={e=>{e.stopPropagation();setMenu(menu==="site"?null:"site")}}><PanelLeft/></Button>
        <span className="mx-1 h-4 border-l"/>
        <button className="hidden text-sm text-muted-foreground hover:underline sm:block" onClick={reset}>Home</button>
        <ChevronRight className="hidden size-3.5 text-muted-foreground sm:block"/>
        <span className="text-sm">{source ? view.product : "Studio"}</span>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label="Change website theme" onClick={()=>setTheme(theme==="dark"?"light":"dark")}>{theme==="dark"?<Moon/>:<Sun/>}</Button>
        <Button size="sm" variant="ghost" aria-label="Sample account" onClick={e=>{e.stopPropagation();setMenu(menu==="account"?null:"account")}}>
          <span className="grid size-5 place-content-center rounded-full bg-muted text-[9px]">{PERSON.split(" ").map(p=>p.charAt(0)).join("")}</span>
          <span className="hidden sm:inline">{PERSON}</span><ChevronDown/>
        </Button>
      </div>
      {menu && <div className={"absolute top-13 rounded-lg border bg-popover p-3 text-sm shadow-lg "+(menu==="account"?"right-4":"left-4")}>
        {menu==="account"? <>{PERSON} · Sample account</>:<Button variant="ghost" onClick={reset}>{view.product} / {title}</Button>}
      </div>}
    </header>
    <main className="flex flex-col gap-4 p-4 md:p-6">
      {problem ? <div role="status" className="flex flex-col items-start gap-4 py-8">
        <h1 className="text-xl font-semibold">{view.scenario==="Failed"?"Couldn’t load "+view.product:"Loading "+view.product+"…"}</h1>
        {view.scenario==="Failed"? <p className="text-sm">The connection was interrupted. Try loading the page again.</p>:<div className="h-28 w-full rounded-lg bg-muted"/>}
        <Button onClick={retry}>{view.scenario==="Failed"?"Try again":"Finish loading sample"}</Button>
      </div> : source ? <>
        <StudioPageHeader title={source.page} description={view.product+" / "+source.project}/>
        {view.scenario==="Empty"?<Button onClick={retry}>Load sample records</Button>:
          <article className="flex max-w-prose flex-col gap-3 border-y py-5"><h2 className="text-lg font-medium">{source.title}</h2><p className="text-sm">{source.summary}</p></article>}
      </> : selection ? <>
        <Button variant="ghost" className="w-fit" onClick={()=>setDetail(null)}><ArrowLeft/>Videos</Button>
        <article className="flex flex-col gap-3 py-3" data-entity={selection.id}>
          <h1 className="text-xl font-semibold">{selection.displayTitle}</h1>
          <div className="flex items-center gap-3 text-sm text-muted-foreground"><StateBadge state={selection.state}/>{selection.channelTitle} · Revision {selection.version}</div>
          {selection.id===TARGET && <div className="mt-4 flex max-w-prose flex-col gap-3 border-y py-5"><h2 className="font-medium">Description</h2>
            <p className="text-sm">Watch how a solo developer uses Workbench to check customer research in Mentat, plan a release in Fuseki and prepare a launch video in Benevox.</p>
            <p className="text-sm text-muted-foreground">{selection.publishedAtUtc?"Published in this mock":"Saved as a draft"}</p></div>}
        </article>
      </> : <>
        <StudioPageHeader title={title} description="Every video you are making, by the stage it is in."
          actions={<Button onClick={()=>{setAdding(true);requestAnimationFrame(()=>input.current?.focus())}}>New video</Button>}/>
        {adding && <form className="flex flex-col gap-3 rounded-lg border p-4" onSubmit={e=>{
          e.preventDefault()
          const title = input.current?.value.trim()
          if(!title) {setError("Enter a title for the sample video.");return}
          setExtra([{...DRAFT,id:"sample-"+extra.length,state:"Ideation",version:1,displayTitle:title,logLine:title},...extra])
          reset()
        }}>
          <label htmlFor="title" className="text-sm">Video title for {CHANNEL}</label>
          <Input ref={input} id="title" maxLength={120} onChange={()=>setError("")}/>
          {error && <span role="alert">{error}</span>}
          <div className="flex gap-2"><Button>Add sample video</Button><Button type="button" variant="outline" onClick={reset}>Cancel</Button></div>
        </form>}
        <VideoFilters key={formKey} filters={filters} channels={channels} onChange={next=>{setPage(0);setFilters({...filters,...next})}}/>
        {view.scenario==="Missing" && <div className="flex items-center gap-4 text-sm" role="status">This draft is missing. <Button variant="outline" onClick={retry}>Restore sample</Button></div>}
        {!rows.length ? <div className="py-8 text-sm">No videos yet. Add a video or <button className="underline" onClick={retry}>load sample videos</button>.</div> :
          !matching.length ? <div className="flex items-center gap-3 py-8 text-sm">No videos match. <Button variant="outline" onClick={reset}>Clear filters</Button></div> :
          filters.view==="table" ? <OpenVideo.Provider value={open}><VideoTable cards={visible}/></OpenVideo.Provider> :
          <div className="flex gap-4 overflow-auto pb-2">{PRODUCTION_STATES.map(state=>{
            const cards = visible.filter(v=>v.state===state)
            return cards.length>0 && <div className="flex w-52 shrink-0 flex-col gap-3" key={state}>
              <h2 className="text-sm font-semibold">{PRODUCTION_STATE_LABELS[state]}</h2>
              {cards.map(v=><button className="rounded-lg border p-3 text-left text-sm hover:bg-muted" key={v.id} onClick={()=>open(studioVideoRoute(v.id))}>{v.displayTitle}</button>)}
            </div>
          })}</div>}
        {matching.length>PAGE_SIZE && <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button variant="outline" disabled={!page} onClick={()=>changePage(page-1)}>Previous</Button>
          {page+1} of {Math.ceil(matching.length/PAGE_SIZE)} pages
          <Button variant="outline" disabled={(page+1)*PAGE_SIZE>=matching.length} onClick={()=>changePage(page+1)}>Next</Button>
        </div>}
      </>}
    </main>
  </div>
}

const mount = document.getElementById("site")
if(!mount) throw Error("Missing site mount.")
const root = createRoot(mount)
window.previewSite = {render:(view, retry)=>root.render(<Site key={view.product+view.scenario} view={view} retry={retry}/>)}
