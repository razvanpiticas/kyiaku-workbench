export type Environment = Readonly<Record<string, string | undefined>>

/** Windows variable names ignore case, but a copied environment object does not. */
export function readVariable(env: Environment, name: string): string | undefined {
  if (process.platform !== "win32") return env[name]
  const key = Object.keys(env).find(candidate => candidate.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}
