import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"

import { renameWhenFree } from "@workbench/helper/whole-file"

import type { Copying, KeptPart, PartEnding, PartStore } from "../../application/editor/kept-parts.ts"
import { removeFolder } from "../folders.ts"

/** Its name in the folder of the video editor. */
const PARTS_FOLDER = "parts"
const INDEX_FILE = "parts.db"
/** What the ending of an unfinished part is. A power cut leaves it, and no row names it. */
const UNFINISHED = ".part"
/** Parts lie in folders by the first letters of their keys, so that none holds thousands. */
const FOLDER_LETTERS = 2
/** A virus scanner lets go of a new file by then. */
const SCAN_WAIT_MS = 2_000

const TABLES = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS kept (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS parts (key TEXT PRIMARY KEY, ending TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
  about TEXT NOT NULL, used_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS parts_by_use ON parts (used_at);
CREATE TABLE IF NOT EXISTS uses (project TEXT NOT NULL, key TEXT NOT NULL REFERENCES parts ON DELETE CASCADE, PRIMARY KEY (project, key)) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS uses_by_key ON uses (key);
CREATE TABLE IF NOT EXISTS exports (id TEXT PRIMARY KEY, project TEXT NOT NULL, part_count INTEGER NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS made_of (export TEXT NOT NULL REFERENCES exports ON DELETE CASCADE, key TEXT NOT NULL REFERENCES parts ON DELETE CASCADE,
  PRIMARY KEY (export, key)) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS made_of_by_key ON made_of (key);
CREATE TABLE IF NOT EXISTS not_copied (fingerprint TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS copied_right (fingerprint TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
`

interface PartRow {
  readonly key: string
  readonly ending: string
  readonly bytes: number
  readonly sha256: string
  readonly about: string
  readonly used_at: number
}

/** The kept parts as files, and their list in SQLite: there can be thousands, and a change of one costs next to nothing. */
export class SqlitePartStore implements PartStore {
  readonly #folder: string
  #index: DatabaseSync | undefined
  readonly #statements = new Map<string, StatementSync>()
  #bytes = 0

  /** @param folder The folder of the video editor, which is there. */
  constructor(folder: string) {
    this.#folder = join(folder, PARTS_FOLDER)
  }

  get bytes(): number {
    return this.#bytes
  }

  async open(maker: string): Promise<void> {
    this.close()
    await mkdir(this.#folder, { recursive: true })
    if (!this.#connect()) {
      await removeFolder(this.#folder)
      await mkdir(this.#folder)
      if (!this.#connect()) throw new Error("The list of the finished parts can't be written")
    }
    if (this.#maker !== maker) this.#together(() => {
      this.#forgetAll()
      this.#run("DELETE FROM not_copied")
      this.#run("DELETE FROM copied_right")
      this.#run("INSERT OR REPLACE INTO kept (name, value) VALUES ('maker', ?)", maker)
    })
    await this.#removeUnnamed()
    this.#count()
  }

  find(key: string): KeptPart | undefined {
    const row = this.#prepared("SELECT key, ending, bytes, sha256, about FROM parts WHERE key = ?").get(key) as PartRow | undefined
    return row && { key, bytes: row.bytes, sha256: row.sha256, about: row.about, file: this.#place(key, row.ending) }
  }

  async unfinished(key: string, ending: PartEnding): Promise<string> {
    await mkdir(join(this.#folder, folderOf(key)), { recursive: true })
    return `${this.#place(key, ending)}${UNFINISHED}`
  }

  async discard(key: string, ending: PartEnding): Promise<void> {
    await rm(await this.unfinished(key, ending), { force: true })
  }

  async add({ key, ending, bytes, sha256, about }: Parameters<PartStore["add"]>[0], usedAtMs: number): Promise<KeptPart> {
    const file = this.#place(key, ending)
    await renameWhenFree(`${file}${UNFINISHED}`, file, SCAN_WAIT_MS)
    this.#name({ key, ending, bytes, sha256, about, used_at: usedAtMs })
    this.#count()
    return { key, bytes, sha256, about, file }
  }

  use(project: string, keys: readonly string[], usedAtMs: number): void {
    this.#together(() => {
      for (const key of keys) {
        this.#run("UPDATE parts SET used_at = ? WHERE key = ?", usedAtMs, key)
        this.#run("INSERT OR IGNORE INTO uses (project, key) SELECT ?, key FROM parts WHERE key = ?", project, key)
      }
    })
  }

  byUse(): readonly Pick<KeptPart, "key" | "bytes">[] {
    return this.#prepared("SELECT key, bytes FROM parts ORDER BY used_at, key").all() as unknown as PartRow[]
  }

  /** The rows go first: a file that is in use now has none any more, and goes with the next start. */
  async remove(keys: readonly string[]): Promise<void> {
    const files = keys.flatMap(key => this.find(key)?.file ?? [])
    this.#together(() => { for (const key of keys) this.#run("DELETE FROM parts WHERE key = ?", key) })
    this.#count()
    for (const file of files) await rm(file, { force: true }).catch(() => undefined)
  }

  share(project: string, copy: string): void {
    this.#run("INSERT OR IGNORE INTO uses (project, key) SELECT ?, key FROM uses WHERE project = ?", copy, project)
  }

  leave(project: string): readonly string[] {
    const own = this.#prepared("SELECT key FROM uses WHERE project = ?").all(project) as unknown as Pick<PartRow, "key">[]
    this.#together(() => {
      this.#run("DELETE FROM uses WHERE project = ?", project)
      this.#run("DELETE FROM exports WHERE project = ?", project)
    })
    return own.map(({ key }) => key).filter(key => !this.#prepared("SELECT 1 FROM uses WHERE key = ?").get(key))
  }

  madeOf(exportId: string, project: string, keys: readonly string[]): void {
    const parts = new Set(keys)
    this.#together(() => {
      this.#run("INSERT OR REPLACE INTO exports (id, project, part_count) VALUES (?, ?, ?)", exportId, project, parts.size)
      for (const key of parts) this.#run("INSERT INTO made_of (export, key) SELECT ?, key FROM parts WHERE key = ?", exportId, key)
    })
  }

  isWhole(exportId: string): boolean {
    return this.#prepared("SELECT 1 FROM exports WHERE id = ? AND part_count = (SELECT count(*) FROM made_of WHERE export = id)").get(exportId) !== undefined
  }

  keepExports(exportIds: readonly string[]): void {
    this.#run("DELETE FROM exports WHERE id NOT IN (SELECT value FROM json_each(?))", JSON.stringify(exportIds))
  }

  copying(fingerprint: string): Copying | undefined {
    if (this.#prepared("SELECT 1 FROM not_copied WHERE fingerprint = ?").get(fingerprint)) return "Wrong"
    return this.#prepared("SELECT 1 FROM copied_right WHERE fingerprint = ?").get(fingerprint) && "Right"
  }

  rememberCopying(fingerprints: readonly string[], copying: Copying): void {
    const table = copying === "Wrong" ? "not_copied" : "copied_right"
    this.#together(() => { for (const fingerprint of fingerprints) this.#run(`INSERT OR IGNORE INTO ${table} (fingerprint) VALUES (?)`, fingerprint) })
  }

  async clear(): Promise<boolean> {
    const parts = this.#prepared("SELECT key, ending, bytes, sha256, about, used_at FROM parts").all() as unknown as PartRow[]
    this.#together(() => this.#forgetAll())
    const left = new Set(await this.#removeUnnamed())
    // What still takes room is still named, or nobody could clear it again.
    const inUse = parts.filter(({ key, ending }) => left.has(this.#place(key, ending)))
    this.#together(() => { for (const part of inUse) this.#name(part) })
    this.#count()
    return inUse.length === 0
  }

  close(): void {
    this.#statements.clear()
    this.#index?.close()
    this.#index = undefined
  }

  #name({ key, ending, bytes, sha256, about, used_at: usedAtMs }: PartRow): void {
    this.#run(`INSERT INTO parts (key, ending, bytes, sha256, about, used_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET ending = excluded.ending, bytes = excluded.bytes, sha256 = excluded.sha256, about = excluded.about,
        used_at = excluded.used_at`, key, ending, bytes, sha256, about, usedAtMs)
  }

  #forgetAll(): void {
    this.#run("DELETE FROM parts")
    this.#run("DELETE FROM exports")
  }

  get #maker(): string | undefined {
    return (this.#prepared("SELECT value FROM kept WHERE name = 'maker'").get() as { readonly value: string } | undefined)?.value
  }

  /** False when the list is damaged. */
  #connect(): boolean {
    const index = new DatabaseSync(join(this.#folder, INDEX_FILE))
    try {
      index.exec(TABLES)
      const [found] = index.prepare("PRAGMA quick_check(1)").all()
      if (found?.["quick_check"] !== "ok") throw new Error("The list of the finished parts is damaged")
    } catch {
      index.close()
      return false
    }
    this.#index = index
    return true
  }

  /** Files that no row names: what a power cut or a file in use left. Answers those that are in use now, which go with the next start. */
  async #removeUnnamed(): Promise<string[]> {
    const inUse: string[] = []
    const entries = await readdir(this.#folder, { withFileTypes: true })
    for (const entry of entries.filter(one => one.isDirectory())) {
      const folder = join(this.#folder, entry.name)
      for (const name of await readdir(folder)) {
        const [key = ""] = name.split(".")
        const file = join(folder, name)
        if (this.find(key)?.file !== file) await rm(file, { force: true, recursive: true }).catch(() => inUse.push(file))
      }
    }
    return inUse
  }

  #count(): void {
    this.#bytes = (this.#prepared("SELECT coalesce(sum(bytes), 0) AS bytes FROM parts").get() as unknown as Pick<PartRow, "bytes">).bytes
  }

  #place(key: string, ending: string): string {
    return join(this.#folder, folderOf(key), `${key}.${ending}`)
  }

  #prepared(sql: string): StatementSync {
    if (!this.#index) throw new Error("The finished parts were asked for before their list was opened")
    const statement = this.#statements.get(sql) ?? this.#index.prepare(sql)
    this.#statements.set(sql, statement)
    return statement
  }

  #run(sql: string, ...values: (string | number)[]): void {
    this.#prepared(sql).run(...values)
  }

  /** Many changes at once cost as much as one. */
  #together(change: () => void): void {
    this.#run("BEGIN")
    try {
      change()
      this.#run("COMMIT")
    } catch (error) {
      this.#run("ROLLBACK")
      throw error
    }
  }
}

function folderOf(key: string): string {
  return key.slice(0, FOLDER_LETTERS)
}
