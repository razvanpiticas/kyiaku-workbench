import type { BenevoxAddresses } from "./descriptor.ts"

/** Benevox as its developers run it on this computer. Only a program built by `pnpm dev` holds these addresses. */
export const LOCAL_BENEVOX: BenevoxAddresses = {
  site: "http://localhost:3302",
  gateway: "http://localhost:5673",
  toolServer: "http://localhost:5280/mcp",
}
