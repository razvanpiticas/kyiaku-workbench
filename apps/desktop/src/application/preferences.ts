import type { Profile, Result, Settings } from "@workbench/contracts"

export interface SettingsStore {
  read(): Promise<Settings>
  write(settings: Settings): Promise<void>
}

interface PreferencesListener {
  publish(settings: Settings): void
  /** Receives the cause of a failed write. The member sees only that the choice wasn't saved. */
  failed(error: unknown): void
}

const NOT_SAVED = "Your choice couldn't be saved. Check the free disk space and that Workbench may change its settings, then try again."

/** The member's choices on this computer. */
export class Preferences {
  readonly #store: SettingsStore
  readonly #listener: PreferencesListener
  #settings: Settings
  #saved: Promise<unknown> = Promise.resolve()

  private constructor(store: SettingsStore, settings: Settings, listener: PreferencesListener) {
    this.#store = store
    this.#settings = settings
    this.#listener = listener
  }

  static async load(store: SettingsStore, listener: PreferencesListener): Promise<Preferences> {
    return new Preferences(store, await store.read(), listener)
  }

  get current(): Settings {
    return this.#settings
  }

  select(profile: Profile): Promise<Result<Settings>> {
    return this.#change(settings => ({ ...settings, selected: profile }))
  }

  /** Leaves setup without starting an agent. A finished setup stays finished. */
  defer(): Promise<Result<Settings>> {
    return this.#change(settings => settings.setup === "new" ? { ...settings, setup: "deferred" } : settings)
  }

  /** One change at a time, each made to what the one before it saved. */
  #change(apply: (settings: Settings) => Settings): Promise<Result<Settings>> {
    const change = this.#saved.then(async (): Promise<Result<Settings>> => {
      const settings = apply(this.#settings)
      if (settings === this.#settings) return { ok: true, value: settings }
      try {
        await this.#store.write(settings)
      } catch (error) {
        this.#listener.failed(error)
        return { ok: false, error: { code: "denied", reason: NOT_SAVED, recovery: "retry" } }
      }
      this.#settings = settings
      this.#listener.publish(settings)
      return { ok: true, value: settings }
    })
    // Whoever asked hears about anything unexpected. The next change starts from the last saved settings.
    this.#saved = change.catch(() => undefined)
    return change
  }
}
