/** The switches with which Chromium lets another program see and press everything in its pages. */
const SWITCHES = ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-io-pipes"]

/**
 * The switch that would open this start to another program, if a released build was given one. Such a program could
 * approve a delete in the member's place and read what their product sessions hold.
 */
export function remoteControl(channel: "test" | "production", isSet: (name: string) => boolean): string | undefined {
  return channel === "production" ? SWITCHES.find(isSet) : undefined
}
