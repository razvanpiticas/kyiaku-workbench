// Runs in the helper of a test and, through its variables, in the Workbench that this helper starts. It connects that one to
// the test's fake products, because nobody else can reach a Workbench without a window. Only a copy run from its source
// reads NODE_OPTIONS.
if (process.argv.includes("--background")) {
  // Node loads this before Electron added its own modules.
  setImmediate(async () => {
    await import("./dev-world.mjs")
    // An agent and its tools are programs of their own, and get none of this.
    delete process.env["NODE_OPTIONS"]
    delete process.env["WORKBENCH_DEV_WORLD"]
  })
}
