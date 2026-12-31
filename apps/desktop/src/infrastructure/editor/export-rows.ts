import { lstat, readFile, realpath } from "node:fs/promises"
import { basename, extname, isAbsolute, resolve } from "node:path"

import { LINK_LIMIT, rowsSchema, type ExportVideoInput } from "@workbench/contracts"

import type { LocalFiles } from "../../application/editor/local-files.ts"
import { FolderRefusal } from "../../application/editor/scene-files.ts"

type Rows = Exclude<ExportVideoInput["rows"], string | undefined>
const PICTURE = /\.(?:avif|apng|jpe?g|png|gif|webp|svg)$/i

/** A list on this computer is read here. The page sees the values and the pictures' ids, never the locations of the files. */
export class ExportRows {
  readonly #files: Pick<LocalFiles, "add">

  constructor(files: Pick<LocalFiles, "add">) {
    this.#files = files
  }

  async read(source: Rows | string, signal: AbortSignal): Promise<Rows> {
    const rows = typeof source === "string" ? await rowsIn(source, signal) : source
    const pictures = new Map<string, Awaited<ReturnType<ExportRows["picture"]>>>()
    const result: Rows = []
    for (const row of rows) {
      signal.throwIfAborted()
      const cells = Object.entries(row)
      for (const cell of cells) {
        const path = cell[1]
        if (typeof path !== "string" || !isAbsolute(path) || !PICTURE.test(path)) continue
        const seen = pictures.get(path) ?? await this.picture(path)
        pictures.set(path, seen)
        cell[1] = seen
      }
      result.push(Object.fromEntries(cells))
    }
    if (JSON.stringify(result).length > LINK_LIMIT) throw new FolderRefusal("Give fewer rows at a time.")
    return result
  }

  /** A missing picture holds only its own row back. */
  async picture(path: string) {
    try {
      const file = await localFile(path)
      const picture = await this.#files.add(file, ["Picture"])
      if (picture.ok) return picture.value
    } catch {
      // As for a file whose contents aren't a picture.
    }
    return { $missingPicture: basename(path) }
  }
}

async function localFile(path: string): Promise<string> {
  if (!isAbsolute(path) || /^[/\\]{2}/.test(path) || !(await lstat(path)).isFile()) throw new FolderRefusal("Give the full path of a file on this computer.")
  const file = await realpath(resolve(path))
  if (/^[/\\]{2}/.test(file)) throw new FolderRefusal("Give a file on this computer.")
  return file
}

async function rowsIn(path: string, signal: AbortSignal): Promise<Rows> {
  const ending = extname(path).toLowerCase()
  if (ending !== ".csv" && ending !== ".json") throw new FolderRefusal("Give a CSV with column names, or a JSON list of rows.")
  try {
    const file = await localFile(path)
    if ((await lstat(file)).size > LINK_LIMIT) throw new FolderRefusal("Give fewer rows at a time.")
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file, { signal }))
    return rowsSchema.parse(ending === ".csv" ? csv(text) : JSON.parse(text))
  } catch (error) {
    if (error instanceof FolderRefusal || signal.aborted) throw error
    throw new FolderRefusal("Couldn't read the rows. Give a UTF-8 CSV with column names, or a JSON list of objects.", { cause: error })
  }
}

/** Quoted fields can hold commas, line breaks and doubled quotes. A blank line is not a row. */
function csv(source: string): Rows {
  const records: string[][] = []
  let row: string[] = []
  let value = ""
  let quoted = false
  let closed = false
  for (let at = 0; at <= source.length; at++) {
    const c = source[at]
    if (quoted) {
      if (c === undefined) throw new FolderRefusal("A quoted field has no closing quote.")
      if (c !== '"') value += c
      else if (source[at + 1] === '"') {
        value += '"'
        at++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === "," || c === "\n" || c === "\r" || c === undefined) {
      const empty = !row.length && !closed && !value.length
      row.push(value)
      value = ""
      closed = false
      if (c === ",") continue
      if (!empty) records.push(row)
      row = []
      if (c === "\r" && source[at + 1] === "\n") at++
    } else if (closed || c === '"' && value) throw new FolderRefusal("A quote is out of place in the CSV.")
    else if (c === '"') quoted = true
    else value += c
  }
  const header = records.shift()?.map(name => name.trim())
  if (!header || header.some(name => !name) || new Set(header).size !== header.length) throw new FolderRefusal("Give each column its own name in the first row.")
  return records.map((record, index) => {
    if (record.length !== header.length) throw new FolderRefusal("Row " + (index + 2) + " has the wrong number of columns.")
    return Object.fromEntries(header.map((name, at) => [name, record[at] ?? ""]))
  })
}
