import { session, type Session } from "electron"

/**
 * The session of Workbench's own window, or one for its own requests under a name. No product site ever runs in it.
 *
 * Chromium gives every session a spell checker, and fetches the dictionary for that from Google as soon as the session
 * exists. Nobody writes a text in these, so they get none. A product site keeps it, as in any browser.
 */
export function ownSession(partition?: string): Session {
  const own = partition === undefined ? session.defaultSession : session.fromPartition(partition)
  own.setSpellCheckerEnabled(false)
  // The download is already on its way by now, and only a checker without languages gives it up.
  own.setSpellCheckerLanguages([])
  return own
}
