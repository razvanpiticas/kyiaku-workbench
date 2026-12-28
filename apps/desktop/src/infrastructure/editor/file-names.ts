import { FILE_NAME_LENGTH, fileNameSchema } from "@workbench/contracts"

/**
 * The name of a file from a web page as a file here can have it: those can be longer than one here gets. The ending stays,
 * for it says what the file is.
 *
 * @param nameless What it is called whose own name no file can have.
 */
export function fileNameFor(name: string, nameless: string): string {
  if (fileNameSchema.safeParse(name).success) return name
  const ending = name.slice(name.lastIndexOf("."))
  // Without half of a letter that takes two places, such as an emoji.
  const shortened = name.slice(0, Math.min(name.length, FILE_NAME_LENGTH) - ending.length).replace(/[\uD800-\uDBFF]$/, "") + ending
  return fileNameSchema.safeParse(shortened).success ? shortened : nameless + ending
}
