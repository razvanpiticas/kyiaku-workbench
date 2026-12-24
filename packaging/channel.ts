/** Everything an installed Workbench owns by name. Test builds never share a name with the released product. */
export interface Channel {
  readonly name: "test" | "dev" | "production"
  readonly appId: string
  readonly productName: string
  /** Command name on Linux. */
  readonly executable: string
  /** Name of the one login-startup entry the helper may register. */
  readonly startupEntry: string
  /** What a link that opens this Workbench begins with, before `://`. */
  readonly scheme: string
  /** A released channel refuses remote control and Node's inspector, and signs with keys from the release environment. */
  readonly released: boolean
  /** Where an installed app reads its newest manifest, without a trailing slash. */
  readonly updates: string
}

export const CHANNELS: Readonly<Record<Channel["name"], Channel>> = {
  test: {
    name: "test",
    appId: "com.kyiaku.workbench.test",
    productName: "Workbench Test",
    executable: "workbench-test",
    startupEntry: "com.kyiaku.workbench.test.helper",
    scheme: "kyiaku-workbench-test",
    released: false,
    // Reserved by RFC 2606, so a test manifest can never point at a real download.
    updates: "https://release.test",
  },
  dev: {
    name: "dev",
    appId: "com.kyiaku.workbench.dev",
    productName: "Workbench Dev",
    executable: "workbench-dev",
    startupEntry: "com.kyiaku.workbench.dev.helper",
    scheme: "kyiaku-workbench-dev",
    released: true,
    updates: "https://kyiaku.com/workbench/updates/dev",
  },
  production: {
    name: "production",
    appId: "com.kyiaku.workbench",
    productName: "Workbench",
    executable: "workbench",
    startupEntry: "com.kyiaku.workbench.helper",
    scheme: "kyiaku-workbench",
    released: true,
    updates: "https://kyiaku.com/workbench/updates",
  },
}

/** The build replaces this variable with the chosen channel, so a program can't change channel at run time. */
export const currentChannel: Channel = readChannel(process.env["WORKBENCH_CHANNEL"])

export function readChannel(name: string | undefined): Channel {
  switch (name) {
    case undefined:
    case "test":
      return CHANNELS.test
    case "dev":
      return CHANNELS.dev
    case "production":
      return CHANNELS.production
    default:
      throw new Error(`Unknown WORKBENCH_CHANNEL ${name}`)
  }
}
