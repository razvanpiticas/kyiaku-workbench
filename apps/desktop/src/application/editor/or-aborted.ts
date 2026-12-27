/** What is waited for goes on when only the waiting ends. */
export async function orAborted(made: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers<never>()
  const abort = () => reject(signal.reason as Error)
  signal.addEventListener("abort", abort, { once: true })
  try {
    await Promise.race([made, promise])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}
