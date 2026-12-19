/** The address as the sites read it. They take doubled slashes and encoded letters for the same page. */
export function plainAddress(url: URL): URL | undefined {
  const plain = new URL(url)
  try {
    plain.pathname = decodeURIComponent(url.pathname).replace(/[\\/]+/g, "/")
    return plain
  } catch {
    // No page of the sites has an address that can't be decoded.
    return undefined
  }
}
