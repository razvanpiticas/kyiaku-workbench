/** Works at once and then again every so often, until it is stopped. Work that fails ends it. */
export async function repeat(work: () => Promise<unknown>, everyMs: number, stopped: AbortSignal): Promise<void> {
  await work()
  if (stopped.aborted) return
  await new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => void work().catch((error: unknown) => {
      clearInterval(timer)
      reject(error)
    }), everyMs)
    stopped.addEventListener("abort", () => {
      clearInterval(timer)
      resolve()
    }, { once: true })
  })
}
