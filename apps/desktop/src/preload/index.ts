import { CHANNEL, hostEventSchema, type WorkbenchBridge } from "@workbench/contracts"
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

const bridge: WorkbenchBridge = {
  setup: request => ipcRenderer.invoke(CHANNEL.setup, request),
  select: profile => ipcRenderer.invoke(CHANNEL.select, profile),
  defer: () => ipcRenderer.invoke(CHANNEL.defer),
  start: profile => ipcRenderer.invoke(CHANNEL.start, profile),
  cancelStart: () => ipcRenderer.invoke(CHANNEL.cancelStart),
  writeInput: (terminal, data) => ipcRenderer.invoke(CHANNEL.writeInput, { terminal, data }),
  resize: (terminal, size) => ipcRenderer.invoke(CHANNEL.resize, { terminal, size }),
  acknowledge: (terminal, characters) => ipcRenderer.invoke(CHANNEL.acknowledge, { terminal, characters }),
  openLink: url => ipcRenderer.invoke(CHANNEL.openLink, url),
  enlarge: large => ipcRenderer.invoke(CHANNEL.enlarge, large),
  fullscreen: on => ipcRenderer.invoke(CHANNEL.fullscreen, on),
  instructions: tool => ipcRenderer.invoke(CHANNEL.instructions, tool),
  helper: action => ipcRenderer.invoke(CHANNEL.helper, action),
  signIn: product => ipcRenderer.invoke(CHANNEL.signIn, product),
  open: product => ipcRenderer.invoke(CHANNEL.open, product),
  reload: product => ipcRenderer.invoke(CHANNEL.reload, product),
  home: product => ipcRenderer.invoke(CHANNEL.home, product),
  browse: product => ipcRenderer.invoke(CHANNEL.browse, product),
  dismissHeld: product => ipcRenderer.invoke(CHANNEL.dismissHeld, product),
  place: bounds => ipcRenderer.invoke(CHANNEL.place, bounds),
  show: operationId => ipcRenderer.invoke(CHANNEL.show, operationId),
  join: visible => ipcRenderer.invoke(CHANNEL.join, visible),
  retryUpdate: () => ipcRenderer.invoke(CHANNEL.retryUpdate),
  restart: accepted => ipcRenderer.invoke(CHANNEL.restart, accepted),
  close: () => ipcRenderer.invoke(CHANNEL.close),
  stay: () => ipcRenderer.invoke(CHANNEL.stay),
  decide: decision => ipcRenderer.invoke(CHANNEL.decide, decision),
  subscribe: listener => {
    const receive = (_event: IpcRendererEvent, message: unknown) => listener(hostEventSchema.parse(message))
    ipcRenderer.on(CHANNEL.event, receive)
    void ipcRenderer.invoke(CHANNEL.ready)
    return () => ipcRenderer.off(CHANNEL.event, receive)
  },
  drawn: () => ipcRenderer.invoke(CHANNEL.drawn),
}

contextBridge.exposeInMainWorld("workbench", bridge)
