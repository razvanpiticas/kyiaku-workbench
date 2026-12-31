import { CHANNEL, hostEventSchema, tabKeySchema, type WorkbenchBridge } from "@workbench/contracts"
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

const bridge: WorkbenchBridge = {
  setup: request => ipcRenderer.invoke(CHANNEL.setup, request),
  select: profile => ipcRenderer.invoke(CHANNEL.select, profile),
  defer: () => ipcRenderer.invoke(CHANNEL.defer),
  openTab: tab => ipcRenderer.invoke(CHANNEL.openTab, tab),
  cancelStart: () => ipcRenderer.invoke(CHANNEL.cancelStart),
  selectTab: session => ipcRenderer.invoke(CHANNEL.selectTab, session),
  closeTab: session => ipcRenderer.invoke(CHANNEL.closeTab, session),
  chooseFolder: () => ipcRenderer.invoke(CHANNEL.chooseFolder),
  writeInput: (terminal, data) => ipcRenderer.invoke(CHANNEL.writeInput, { terminal, data }),
  resize: (terminal, size) => ipcRenderer.invoke(CHANNEL.resize, { terminal, size }),
  acknowledge: (terminal, characters) => ipcRenderer.invoke(CHANNEL.acknowledge, { terminal, characters }),
  agentState: (terminal, state) => ipcRenderer.invoke(CHANNEL.agentState, { terminal, ...state }),
  openLink: url => ipcRenderer.invoke(CHANNEL.openLink, url),
  textSize: size => ipcRenderer.invoke(CHANNEL.textSize, size),
  fullscreen: on => ipcRenderer.invoke(CHANNEL.fullscreen, on),
  instructions: tool => ipcRenderer.invoke(CHANNEL.instructions, tool),
  helper: action => ipcRenderer.invoke(CHANNEL.helper, action),
  routines: request => ipcRenderer.invoke(CHANNEL.routines, request),
  open: product => ipcRenderer.invoke(CHANNEL.open, product),
  signIn: product => ipcRenderer.invoke(CHANNEL.signIn, product),
  reload: product => ipcRenderer.invoke(CHANNEL.reload, product),
  home: product => ipcRenderer.invoke(CHANNEL.home, product),
  browse: product => ipcRenderer.invoke(CHANNEL.browse, product),
  dismissHeld: product => ipcRenderer.invoke(CHANNEL.dismissHeld, product),
  enterSite: product => ipcRenderer.invoke(CHANNEL.enterSite, product),
  place: bounds => ipcRenderer.invoke(CHANNEL.place, bounds),
  show: operationId => ipcRenderer.invoke(CHANNEL.show, operationId),
  answer: (question, option) => ipcRenderer.invoke(CHANNEL.answer, { question, option }),
  join: visible => ipcRenderer.invoke(CHANNEL.join, visible),
  retryUpdate: () => ipcRenderer.invoke(CHANNEL.retryUpdate),
  restart: accepted => ipcRenderer.invoke(CHANNEL.restart, accepted),
  installVideoTools: () => ipcRenderer.invoke(CHANNEL.installVideoTools),
  stopVideoTools: () => ipcRenderer.invoke(CHANNEL.stopVideoTools),
  removeVideoTools: () => ipcRenderer.invoke(CHANNEL.removeVideoTools),
  removePersonTools: () => ipcRenderer.invoke(CHANNEL.removePersonTools),
  clearFinishedParts: () => ipcRenderer.invoke(CHANNEL.clearFinishedParts),
  subscribe: listener => {
    const receive = (_event: IpcRendererEvent, message: unknown) => listener(hostEventSchema.parse(message))
    ipcRenderer.on(CHANNEL.event, receive)
    void ipcRenderer.invoke(CHANNEL.ready)
    return () => ipcRenderer.off(CHANNEL.event, receive)
  },
  hearKeys: listener => {
    const receive = (_event: IpcRendererEvent, key: unknown) => listener(tabKeySchema.parse(key))
    ipcRenderer.on(CHANNEL.key, receive)
    return () => ipcRenderer.off(CHANNEL.key, receive)
  },
  drawn: () => ipcRenderer.invoke(CHANNEL.drawn),
}

contextBridge.exposeInMainWorld("workbench", bridge)
