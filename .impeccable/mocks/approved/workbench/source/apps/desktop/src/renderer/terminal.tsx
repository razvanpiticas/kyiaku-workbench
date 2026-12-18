import type { RefObject } from "react"
import { ArrowUpRight, Check, ChevronRight, LockKeyhole, RotateCcw } from "lucide-react"
import { DRAFT, PRODUCTS, SOURCES, type Agent, type Decision, type Product } from "./preview"

interface TerminalProps {
  agent: Agent
  decision: Decision
  source:RefObject<HTMLButtonElement|null>
  navigate:(product:Product)=>void
  decide:(choice:Decision)=>void
  reset:()=>void
  blocked:boolean
}

export function Terminal({agent,decision,source,navigate,decide,reset,blocked}:TerminalProps) {
  const waiting = decision==="pending"
  return <>
    <div className="scrollback" tabIndex={0} role="region" aria-label="Terminal output">
      <div className="transcript">
        <div className="command"><ChevronRight/>Prepare our launch video using the research and release notes.</div>
        <div className="operations">
          {(["Mentat","Fuseki"] as const).map(product=>
            <div className="operation" key={product}>
              <span>Read <button onClick={()=>navigate(product)}>{product} / {SOURCES[product].project}<ArrowUpRight/></button></span>
              <small>{SOURCES[product].page}</small>
            </div>)}
          <div className="operation"><span>Updated <button onClick={()=>navigate("Benevox")}>Benevox / {DRAFT.channelTitle}<ArrowUpRight/></button></span>
            <small>Video title and description</small>
          </div>
        </div>
        <div className="result">
          <div className="saved"><Check/>{decision==="published"?"Published in the mock.":"Draft saved in Benevox."}</div>
          <button className="result-link" ref={source} onClick={()=>navigate("Benevox")} title="Show this video in Benevox">{DRAFT.displayTitle}</button>
        </div>
      </div>
      <div className="rule"/>
      <section className="approval" aria-live="polite">
        <div className="question">
          {waiting?<LockKeyhole/>:<Check/>}
          <div>
            <h1>{waiting?"Publish to YouTube?":decision==="draft"?"Kept as a draft":"Sample published"}</h1>
            <p>{waiting?<>{DRAFT.channelTitle} · Public · Revision {DRAFT.version}</>:decision==="draft"?"The video is still unpublished.":"Nothing was sent to YouTube."}</p>
          </div>
        </div>
        {waiting?<>
          {blocked && <p className="refusal">Reload the draft before publishing.</p>}
          <div className="choices">
            <button onClick={()=>decide("draft")}>Keep draft</button>
            <button className="primary" disabled={blocked} onClick={()=>decide("published")}>Publish now</button>
          </div>
        </>:<button className="again" onClick={reset}><RotateCcw/>Replay launch review</button>}
      </section>
      {!waiting && <div className="prompt"><ChevronRight/><span/>{agent} ready</div>}
    </div>
    <div className="status">
      <span className={waiting?"waiting":"ready"}>{waiting?"Awaiting approval":agent+" ready"}</span><i/>
      <span>{PRODUCTS.length} products connected</span>
    </div>
  </>
}
