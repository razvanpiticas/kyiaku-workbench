const MEGABYTE = 1_000_000
const GIGABYTE = 1_000_000_000

/** The size of a file as the product's pages write it: "640 MB", "1.2 GB". */
export function fileSize(bytes: number): string {
  return bytes >= GIGABYTE ? `${(bytes / GIGABYTE).toFixed(1)} GB` : `${Math.round(bytes / MEGABYTE)} MB`
}
