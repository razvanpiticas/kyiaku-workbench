/** Everything an installed Workbench owns by name. Test builds never share a name with the released product. */
export interface Channel {
  readonly name: "test" | "production"
  readonly appId: string
  readonly productName: string
  /** Command name on Linux. */
  readonly executable: string
  /** Name of the one login-startup entry the helper may register. */
  readonly startupEntry: string
}

const CHANNELS: Readonly<Record<Channel["name"], Channel>> = {
  test: {
    name: "test",
    appId: "com.kyiaku.workbench.test",
    productName: "Workbench Test",
    executable: "workbench-test",
    startupEntry: "com.kyiaku.workbench.test.helper",
  },
  production: {
    name: "production",
    appId: "com.kyiaku.workbench",
    productName: "Workbench",
    executable: "workbench",
    startupEntry: "com.kyiaku.workbench.helper",
  },
}

/** The build replaces this variable with the chosen channel, so a program can't change channel at run time. */
export const currentChannel: Channel = readChannel(process.env["WORKBENCH_CHANNEL"])

function readChannel(name: string | undefined): Channel {
  switch (name) {
    case undefined:
    case "test":
      return CHANNELS.test
    case "production":
      return CHANNELS.production
    default:
      throw new Error(`Unknown WORKBENCH_CHANNEL ${name}`)
  }
}
