import { CHANNEL, type HostEvent, type TabKey } from "@workbench/contracts"
import type { BrowserWindow } from "electron"

/**
 * The way from the program to whichever window is open. While none is, an event goes nowhere: a new window asks for the
 * state of everything as soon as its page is ready.
 */
export class HostEvents {
  #window: BrowserWindow | undefined

  attach(window: BrowserWindow): void {
    this.#window = window
  }

  publish(event: HostEvent): void {
    this.#send(CHANNEL.event, event)
  }

  /** A key of the console's tabs that was pressed while a site or the page had the keyboard. */
  key(key: TabKey): void {
    this.#send(CHANNEL.key, key)
  }

  #send(channel: string, message: HostEvent | TabKey): void {
    if (this.#window && !this.#window.isDestroyed()) this.#window.webContents.send(channel, message)
  }
}
