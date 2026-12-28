import { lookup } from "node:dns/promises"
import { createServer, type Server } from "node:http"
import { BlockList, connect, isIP, type AddressInfo } from "node:net"
import type { Duplex } from "node:stream"

/** The addresses that belong to this computer, to its network, or to nobody on the internet. */
const NOT_PUBLIC = new BlockList()
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) NOT_PUBLIC.addSubnet(net, prefix, "ipv4")
/** Those that carry another address in them: it could be one of the above. */
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) NOT_PUBLIC.addSubnet(net, prefix, "ipv6")

/** Everything that is routed on the internet stands in this one net. */
const PUBLIC_SIX = new BlockList()
PUBLIC_SIX.addSubnet("2000::", 3, "ipv6")

const HTTPS_PORT = "443"
const CONNECTS_WITHIN_MS = 10_000

/** Whether an address is one of the internet, and none of this computer, its network or a reserved one. */
export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !NOT_PUBLIC.check(address, "ipv4")
  return isIP(address) === 6 && PUBLIC_SIX.check(address, "ipv6") && !NOT_PUBLIC.check(address, "ipv6")
}

/**
 * The way to the internet for a window that opens pages which somebody else named: a proxy on this computer that connects to
 * public addresses by HTTPS and to nothing else. It looks a name up itself and connects to the very address that it judged, so a
 * name that answers with another address the next time leads nowhere.
 */
export class PublicNet {
  readonly #server: Server
  readonly #open = new Set<Duplex>()

  private constructor(server: Server) {
    this.#server = server
    // A page without HTTPS would ask here.
    server.on("request", (_request, response) => response.writeHead(403).end())
    server.on("connect", (request, socket) => {
      this.#keep(socket)
      void this.#lead(request.url ?? "", socket)
    })
  }

  static async open(): Promise<PublicNet> {
    const net = new PublicNet(createServer())
    await new Promise<void>((resolve, reject) => net.#server.once("error", reject).listen(0, "127.0.0.1", resolve))
    return net
  }

  /** What a session's `proxyRules` name. */
  get rules(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  close(): void {
    this.#server.close()
    for (const socket of this.#open) socket.destroy()
  }

  async #lead(target: string, socket: Duplex): Promise<void> {
    const address = await publicAddressOf(target)
    if (socket.destroyed) return
    if (address === undefined) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")
      return
    }
    const onward = connect({ host: address, port: Number(HTTPS_PORT), timeout: CONNECTS_WITHIN_MS })
    this.#keep(onward)
    onward.once("timeout", () => onward.destroy())
    onward.once("connect", () => {
      onward.setTimeout(0)
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      socket.pipe(onward).pipe(socket)
    })
    onward.once("close", () => socket.destroy())
    socket.once("close", () => onward.destroy())
  }

  #keep(socket: Duplex): void {
    this.#open.add(socket)
    socket.on("error", () => socket.destroy())
    socket.once("close", () => this.#open.delete(socket))
  }
}

/** The address behind `name:443`; undefined for another port, for a name that nobody knows, and when any of its addresses isn't public. */
async function publicAddressOf(target: string): Promise<string | undefined> {
  const at = target.lastIndexOf(":")
  if (target.slice(at + 1) !== HTTPS_PORT) return undefined
  const name = target.slice(0, at).replace(/^\[|\]$/g, "")
  if (name === "") return undefined
  const addresses = await lookup(name, { all: true }).catch(() => [])
  return addresses.length > 0 && addresses.every(({ address }) => isPublicAddress(address)) ? addresses[0]?.address : undefined
}
