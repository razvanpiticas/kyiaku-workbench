import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import { studioVideoRoute } from "@/lib/config/studio-routes"
import { TARGET, type SiteView } from "./preview"

declare const SITE_HTML: string

interface FocusProps {
  source:RefObject<HTMLButtonElement|null>
  view:SiteView
  reload:()=>void
  dismiss:()=>void
}

function watch(frame: HTMLIFrameElement, button:HTMLButtonElement, line: SVGPathElement, view:SiteView) {
  const page = frame.contentDocument
  const website = frame.contentWindow
  if(!page || !website) throw Error("The sample page was not loaded.")
  const scrollport = button.closest(".scrollback")
  if(!scrollport) throw Error("The terminal lost its scroll area.")
  const valid = view.product==="Benevox" && (view.scenario==="Ready"||view.scenario==="Long list")
  const colors = getComputedStyle(frame)
  page.documentElement.style.setProperty("--trace",colors.getPropertyValue("--line"))
  let current:Element|undefined
  let raf = 0

  function update(){
    if(!page || !scrollport) return
    line.removeAttribute("d")
    const box = frame.getBoundingClientRect()
    const matches = Array.from(page.querySelectorAll('[data-route="'+studioVideoRoute(TARGET)+'"],[data-entity="'+TARGET+'"]'))
      .map(e=>e.closest("tr,li,article")).filter((e):e is Element=>!!e && e.getClientRects().length!==0)
    const row = valid && matches.length===1 ? matches[0] : undefined
    if(row!==current){
      current?.removeAttribute("data-traced")
      current = row
      current?.setAttribute("data-traced","")
    }
    if(!row || !box.width) return
    const target = row.getBoundingClientRect()
    const top = page.querySelector("header")?.getBoundingClientRect().bottom
    if(top===undefined || target.top<top-1 || target.bottom>box.height+1 || target.left<0 || page.querySelector('[role="listbox"]')) return
    const mid = Math.round(target.top+target.height/2)
    if(mid>215 && mid<370 && !website?.scrollY && !scrollport.scrollTop && row.tagName==="TR") {
      const align = mid+"px"
      if(scrollport instanceof HTMLElement && scrollport.style.getPropertyValue("--align")!==align)
        scrollport.style.setProperty("--align",align)
    }
    const start = button.getBoundingClientRect()
    const clip = scrollport.getBoundingClientRect()
    if(start.top<clip.top || start.bottom>clip.bottom) return
    const x = Math.round(Math.min(start.right+12,box.left-6))
    const startY = Math.floor(start.top+start.height/2)+0.5
    const endY = Math.floor(box.top+mid)+0.5
    const y = Math.abs(startY-endY)<4 ? endY : startY
    const endX = Math.floor(box.left+target.left)+1
    const split = Math.floor(box.left)+0.5
    const bend = y===endY ? "" : " H"+split+" V"+endY
    line.setAttribute("d","M"+x+" "+y+bend+" H"+endX)
  }
  const schedule = ()=>{
    cancelAnimationFrame(raf)
    raf=requestAnimationFrame(update)
  }
  const observer = new MutationObserver(schedule)
  observer.observe(page.body,{childList:true,subtree:true,attributes:true,attributeFilter:["class","hidden","style"]})
  const size = new ResizeObserver(schedule)
  for(const node of [page.body,frame,button,scrollport]) size.observe(node)
  window.addEventListener("resize",schedule)
  document.addEventListener("scroll",schedule,true)
  website.addEventListener("scroll",schedule,true)
  schedule()
  return ()=>{
    current?.removeAttribute("data-traced")
    line.removeAttribute("d")
    size.disconnect()
    observer.disconnect()
    window.removeEventListener("resize",schedule)
    document.removeEventListener("scroll",schedule,true)
    website.removeEventListener("scroll",schedule,true)
    cancelAnimationFrame(raf)
  }
}

export function Website({source,view,reload,dismiss}:FocusProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  const line = useRef<SVGPathElement>(null)
  const [loaded,setLoaded] = useState(false)
  useLayoutEffect(()=>{
    const site = frame.current
    if(!site || !loaded || !line.current || !source.current) return
    const runtime = site.contentWindow?.previewSite
    if(!runtime) throw Error("Cannot find the local website preview.")
    runtime.render(view,reload)
    site.contentDocument?.addEventListener("pointerdown",dismiss)
    const stop = watch(site,source.current,line.current,view)
    return ()=>{
      site.contentDocument?.removeEventListener("pointerdown",dismiss)
      stop()
    }
  },[source,loaded,view,reload,dismiss])

  return <>
    <iframe ref={frame} title={view.product+" · website preview"} srcDoc={SITE_HTML} onLoad={()=>setLoaded(true)}/>
    <svg aria-hidden="true" className="thread"><path ref={line}/></svg>
  </>
}
