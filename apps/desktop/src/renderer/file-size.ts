const MEGABYTE = 1_000_000
const GIGABYTE = 1_000_000_000

/** The size of a file as the product's pages write it: "640 MB", "1.2 GB". */
export function fileSize(bytes: number): string {
  return bytes >= GIGABYTE ? `${(bytes / GIGABYTE).toFixed(1)} GB` : `${Math.round(bytes / MEGABYTE)} MB`
}

/** The same always in GB, for a size beside its limit: "0 GB", "less than 0.1 GB", "3.2 GB", "20 GB". */
export function gigabytes(bytes: number): string {
  const tenths = bytes / GIGABYTE * 10
  return tenths > 0 && tenths < 1 ? "less than 0.1 GB" : `${Math.round(tenths) / 10} GB`
}
