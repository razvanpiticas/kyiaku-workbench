/** How long a helper that stopped answering still counts as there. It checks in three times as often. */
export const UNAVAILABLE_AFTER_MS = 90_000

/** What came of asking the helper: an answer, nobody there, or somebody there who said nothing. */
export type Contact = "answered" | "absent" | "silent"

export function isAvailable(contact: Contact, lastSeen: Date | undefined, now: Date): boolean {
  switch (contact) {
    case "answered":
      return true
    case "absent":
      return false
    case "silent":
      return lastSeen !== undefined && now.getTime() - lastSeen.getTime() < UNAVAILABLE_AFTER_MS
  }
}
