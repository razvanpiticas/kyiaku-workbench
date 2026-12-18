import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Box, Check, ChevronDown, Columns2, Ellipsis, Eye, History, Maximize, Minimize, RotateCw, Settings, SquareTerminal } from "lucide-react"
import { PRODUCTS, STATES, type Product, type SiteView, type Agent, type Scenario } from "./preview"
import { Terminal } from "./terminal"
import { Website } from "./focus"

declare const KYIAKU:string
declare const MENTAT:string

function mark(name:Product) {
  switch(name){
    case "Mentat": return <img alt="" src={MENTAT}/>
    case "Fuseki": return <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className="fuseki"><path d="M3 3h18l-3.5 4H3zm0 7h12l-3.5 4H3zm0 7h6l-3.5 4H3z"/></svg>
    case "Benevox": return <svg viewBox="0 0 24 24" aria-hidden="true" className="benevox"><path stroke="currentColor" strokeWidth="2.4" d="M2 9v6m5-10v14m5-17v20m5-16v12m5-9v6"/></svg>
  }
}
type Menu = "settings"|"routines"|"agent"|"sample"|"console"|"website"
const INITIAL: SiteView = {product:"Benevox",decision:"pending",reveal:0,scenario:"Ready",inspect:false}

function Workspace() {
  const [view,setView] = useState(INITIAL)
  const [agent,setAgent] = useState<Agent>("Codex")
  const [menu,setMenu] = useState<Menu|null>(null)
  const [fullscreen,setFullscreen] = useState(false)
  const [large,setLarge] = useState(false)
  const [routines,setRoutines] = useState(false)
  const source = useRef<HTMLButtonElement>(null)
  const dismiss = useCallback(()=>setMenu(null),[])
  const reload = useCallback(()=>setView(last=>({...last,scenario:"Ready",inspect:false,reveal:last.reveal+1})),[])
  function reset(){
    setView(last=>({...INITIAL,reveal:last.reveal+1}))
    document.querySelector(".scrollback")?.scrollTo(0,0)
    dismiss()
  }
  function navigate(product:Product,inspect=false) {
    setView(last=>({...last,product,inspect,reveal:last.reveal+1}))
    dismiss()
  }
  function changeScenario(scenario:Scenario) {
    setView(last=>({...last,product:"Benevox",scenario,inspect:false,decision:"pending",reveal:last.reveal+1}))
    dismiss()
  }
  useEffect(()=>{
    const sync = ()=>setFullscreen(!!document.fullscreenElement)
    const close = (e:KeyboardEvent)=>{
      if(e.key==="Escape"){
        document.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus()
        dismiss()
      }
    }
    const outside = (e:Event)=>{if(e.target instanceof Element && !e.target.closest(".dropdown")) dismiss()}
    document.addEventListener("fullscreenchange",sync)
    document.addEventListener("keydown",close)
    document.addEventListener("pointerdown",outside)
    document.addEventListener("focusin",outside)
    return ()=>{
      document.removeEventListener("fullscreenchange",sync)
      document.removeEventListener("keydown",close)
      document.removeEventListener("pointerdown",outside)
      document.removeEventListener("focusin",outside)
    }
  },[dismiss])

  function drop(id:Menu,title:string,trigger:ReactNode,contents:ReactNode){
    return <div className={"dropdown "+id}>
      <button title={title} aria-label={title} aria-expanded={menu===id} onClick={()=>setMenu(menu===id?null:id)}>{trigger}</button>
      {menu===id && <div className="popup">{contents}</div>}
    </div>
  }
  const textButton = <button onClick={()=>{setLarge(!large);dismiss()}}>{large?"Standard":"Larger"} terminal text</button>
  const review = ()=>navigate("Benevox",true)
  const blocked = !(view.scenario==="Ready"||view.scenario==="Long list")
  return <div id="workbench" className={large?"larger":""}>
    <header className="titlebar">
      <div className="brand"><img alt="" src={KYIAKU}/><strong>Workbench</strong></div>
      <nav aria-label="Workbench">
        <button className="active" aria-current="page" title="Workspace" aria-label="Workspace" onClick={()=>{dismiss();source.current?.scrollIntoView({block:"nearest"})}}><Columns2/><span>Workspace</span></button>
        {drop("routines","Routines",<><History/><span>Routines</span></>,<>
          <strong>Background routines</strong>
          <p>Mentat · Nightly distiller</p>
          <p>{routines?"Next sample run at 02:00 on this computer.":"Off on this computer."}</p>
          <button onClick={()=>setRoutines(!routines)}>{routines?"Disable":"Enable"} sample routine</button>
        </>)}
        {drop("settings","Settings",<><Settings/><span>Settings</span></>,textButton)}
      </nav>
      <div className="grow"/>
      {drop("sample","Sample data",<><Box/><span className="mode">Offline mock ·</span><span>Sample data</span><ChevronDown/></>,<>
        <strong>Local mock</strong>
        <p>Only sample records change. Nothing goes online.</p>
        {STATES.map(state=><button key={state} onClick={()=>changeScenario(state)}>{state}{state===view.scenario && <Check/>}</button>)}
        <hr/><button onClick={reset}>Reset launch review</button>
      </>)}
      {document.fullscreenEnabled && <button className="full" aria-label={fullscreen?"Exit full screen":"Full screen"} title={fullscreen?"Exit full screen":"Full screen"}
        onClick={()=>fullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen()}>{fullscreen?<Minimize/>:<Maximize/>}</button>}
    </header>
    <main>
      <section className="left" aria-label="Console">
        <div className="tools">
          {drop("agent","Choose agent",<><SquareTerminal/>{agent}<ChevronDown/></>,<>
            {(["Codex","Claude Code"] as const).map(tool=><button key={tool} onClick={()=>{setAgent(tool);reset()}}>{tool}{agent===tool && <Check/>}</button>)}
            <p>Switching agents restarts the sample.</p>
          </>)}
          <div className="grow"/>
          {drop("console","Console options",<Ellipsis/>,<>{textButton}<button onClick={reset}>Restart sample session</button></>)}
        </div>
        <Terminal agent={agent} decision={view.decision} navigate={navigate} source={source} reset={reset}
          decide={decision=>setView(last=>({...last,decision}))} blocked={blocked}/>
      </section>
      <section className="right" aria-label="Website">
        <div className="tools">
          <div className="tabs" role="group" aria-label="Products">
            {PRODUCTS.map(product=><button key={product} title={product} aria-label={product} aria-pressed={view.product===product} onClick={()=>navigate(product)}>{mark(product)}<span>{product}</span></button>)}
          </div>
          <div className="grow"/>
          {view.product==="Benevox" && !blocked && <button className="review" title="Review video" aria-label="Review video" onClick={review}><Eye/><span>Review video</span></button>}
          <button title="Reload website" aria-label="Reload website" onClick={reload}><RotateCw/></button>
          <i/>
          {drop("website","Website options",<Ellipsis/>,<>
            <button onClick={()=>navigate("Benevox")}>Show saved video in list</button>
            <button onClick={()=>{reload();dismiss()}}>Reload sample page</button>
          </>)}
        </div>
        <Website view={view} source={source} reload={reload} dismiss={dismiss}/>
      </section>
    </main>
  </div>
}

const app=document.getElementById("app")
if(!app) throw Error("Missing workspace.")
createRoot(app).render(<Workspace/>)
