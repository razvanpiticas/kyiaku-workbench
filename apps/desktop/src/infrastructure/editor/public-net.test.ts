import { connect } from "node:net"

import { afterEach, expect, test } from "vitest"

import { isPublicAddress, PublicNet } from "./public-net.ts"

let net: PublicNet | undefined
afterEach(() => net?.close())

test("an address of this computer, of its network or of nobody is none of the internet", () => {
  for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700::1111"]) expect(isPublicAddress(address), address).toBe(true)
  for (const address of ["127.0.0.1", "10.0.0.7", "172.20.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "ff02::1", "localhost", ""]) expect(isPublicAddress(address), address).toBe(false)
})

test("the way out leads to public addresses by HTTPS and nowhere else", async () => {
  net = await PublicNet.open()
  const port = Number(new URL(net.rules).port)
  /** What the proxy answers first. */
  const said = (request: string) => new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request))
    socket.once("data", data => {
      resolve(data.toString().split("\r\n")[0] ?? "")
      socket.destroy()
    })
    socket.once("error", reject)
  })

  for (const target of ["localhost:443", "127.0.0.1:443", "[::1]:443", "192.168.1.1:443", "169.254.169.254:443", "8.8.8.8:80", "8.8.8.8:22", ":443"]) expect(await said(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`), target).toBe("HTTP/1.1 403 Forbidden")
  expect(await said("GET http://192.168.1.1/ HTTP/1.1\r\nHost: 192.168.1.1\r\n\r\n")).toBe("HTTP/1.1 403 Forbidden")
})
