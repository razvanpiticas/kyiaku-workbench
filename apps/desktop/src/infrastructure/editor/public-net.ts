import type { LookupAddress } from "node:dns"
import { lookup } from "node:dns/promises"
import { createServer, type Server } from "node:http"
import { BlockList, connect, isIP, type AddressInfo, type Socket } from "node:net"
import { networkInterfaces } from "node:os"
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
/** So long one of several addresses is waited for before the next one is tried. */
const NEXT_AFTER_MS = 2_000

/** A network of IPv6 is never smaller, also where the system names an address of it alone. */
const LARGEST_PREFIX_SIX = 64

/** Whether an address is one of the internet, and none of this computer, its network or a reserved one. */
export function isPublicAddress(address: string, interfaces = networkInterfaces()): boolean {
  const family = isIP(address) === 6 ? "ipv6" : "ipv4"
  if (isIP(address) === 0 || NOT_PUBLIC.check(address, family) || netsOf(interfaces).check(address, family)) return false
  return family === "ipv4" || PUBLIC_SIX.check(address, family)
}

/** The networks that this computer stands in. With addresses that are routed on the internet, as most have them with IPv6, only the computer itself can tell them from others. */
function netsOf(interfaces: ReturnType<typeof networkInterfaces>): BlockList {
  const nets = new BlockList()
  for (const { cidr, family, internal } of Object.values(interfaces).flatMap(own => own ?? [])) {
    const [net, prefix] = cidr?.split("/") ?? []
    // The computer's way to itself stands in the lists, and its network of IPv6 would hold every address of IPv4.
    if (internal || net === undefined || prefix === undefined) continue
    if (family === "IPv6") nets.addSubnet(net, Math.min(Number(prefix), LARGEST_PREFIX_SIX), "ipv6")
    else nets.addSubnet(net, Number(prefix), "ipv4")
  }
  return nets
}

/**
 * The way to the internet for a window that opens pages which somebody else named: a proxy on this computer that connects to
 * public addresses by HTTPS and to nothing else. It looks a name up itself and connects to the very addresses that it judged, so a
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
    const addresses = await publicAddressesOf(target)
    if (socket.destroyed) return
    if (addresses.length === 0) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")
      return
    }
    const onward = connectToOneOf(addresses, Number(HTTPS_PORT))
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

/** Connects to the first of some addresses that answers, tried one after another. The page behind the proxy can't try the next one itself. */
export function connectToOneOf(addresses: readonly LookupAddress[], port: number): Socket {
  return connect({
    host: "judged", port, timeout: CONNECTS_WITHIN_MS, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: NEXT_AFTER_MS,
    lookup: (_host, _options, found) => { found(null, [...addresses]) },
  })
}

/** The addresses behind `name:443`; none for another port, for a name that nobody knows, and when any of them isn't public. */
async function publicAddressesOf(target: string): Promise<readonly LookupAddress[]> {
  const at = target.lastIndexOf(":")
  if (target.slice(at + 1) !== HTTPS_PORT) return []
  const name = target.slice(0, at).replace(/^\[|\]$/g, "")
  if (name === "") return []
  const addresses = await lookup(name, { all: true }).catch(() => [])
  return addresses.every(({ address }) => isPublicAddress(address)) ? addresses : []
}
