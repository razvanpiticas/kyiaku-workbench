/** Where one system keeps the versions that follow the installed one, and what a version is made of. */
export interface Layout {
  /** The archive a release is published as. */
  readonly archive: "zip" | "tar.gz"
  /** Only this member writes here. The installed program itself is never changed. */
  versions(installed: string): string
  /** The program inside one version's folder. */
  program(folder: string): string
  /**
   * The system's own command that unpacks an archive into the folder it runs in, where the archive is too. It takes
   * only names inside that folder, because the one of Windows can't open every member's home folder by its path.
   */
  unpack(archive: string): { readonly file: string, readonly args: readonly string[] }
}
