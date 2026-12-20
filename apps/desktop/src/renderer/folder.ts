/** The last part of a path, which names the folder. */
export function folderName(folder: string, home: string): string {
  if (folder === home) return "Home"
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder
}

/** Where that folder is. */
export function parentOf(folder: string): string {
  return folder.replace(/[\\/]+[^\\/]+[\\/]*$/, "")
}
