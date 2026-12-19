/** A reference code starts with the key of its project. */
const REFERENCE_CODE = /^([A-Z][A-Z0-9]*)-\d+$/

/** The key of the project that a code such as KWB-5 belongs to. */
export function projectOfCode(code: string): string | undefined {
  return REFERENCE_CODE.exec(code)?.[1]
}
