import type { ReactNode } from "react"
import { createContext, useContext } from "react"

export const OpenVideo = createContext<(href:string)=>void>(()=>{throw Error("Video route unavailable")})

export default function Link({href,className,children}:{href:string,className:string,children:ReactNode}) {
  const open = useContext(OpenVideo)
  return <a href={"#"+href} data-route={href} className={className} onClick={event=>{
    event.preventDefault()
    open(href)
  }}>{children}</a>
}
