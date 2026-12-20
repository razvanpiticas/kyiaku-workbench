import type { Failure } from "@workbench/contracts"

import type { ControlProblem, PictureProblem } from "./page-driver.ts"

export type Refusal = { readonly ok: false, readonly error: Failure }

export function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"] = "review"): Refusal {
  return { ok: false, error: { code, reason, recovery } }
}

export const PROBLEM: Readonly<Record<ControlProblem, Refusal>> = {
  stale: refusal("stale", "The page changed since it was read. Read it again."),
  missing: refusal("invalid", "Nothing on the page fits. Read the page to see what is there."),
  several: refusal("invalid", "More than one part of the page fits. Add nth, or use a handle from read_page."),
  secret: refusal("denied", "That is a field for a password, code or card. Only the member fills it in."),
  hidden: refusal("invalid", "Something on the page covers it. Read the page again."),
  disabled: refusal("invalid", "This control is switched off on the page."),
  unsupported: refusal("unsupported", "Nothing can be typed into this control."),
  format: refusal("invalid", "This field doesn't take that. Write a date as 2026-12-31 and a time as 14:30."),
}

export const UNPICTURED: Readonly<Record<PictureProblem, Refusal>> = {
  secret: refusal("denied", "A field for a password, code or card is on screen. No picture was taken."),
  unknown: refusal("denied", "The page embeds something that Workbench can't check for secrets. No picture was taken. Read the page instead."),
  tooLarge: refusal("invalid", "The picture is larger than 4 MB. Read the page instead."),
}

/** Another session may use the page now, and whatever this one did there would move what the member sees. */
export const BEHIND = refusal("denied", "The member is looking at another tab of the console, so this session can't use the page. The products' own tools work as before. Ask the member to come back to this tab when you need the page.")
export const SESSION_ENDED = refusal("denied", "This session ended.")
export const CLOSED = refusal("denied", "The page on screen isn't open to agents.")
export const LED_AWAY = refusal("denied", "That was done, but the page it led to isn't open to agents.")
export const UNTRUSTED = refusal("denied", "Untrusted address. Only pages of the product sites open here.")
export const KEYBOARD_IN_SECRET = refusal("denied", "The keyboard is in a field for a password, code or card. Only the member types there.")

/** `what` follows "only the member can". */
export function stopped(what: string): Refusal {
  return refusal("denied", `Only the member can ${what}, so Workbench stopped this request of the site.`)
}

export function noMark(mark: string): Refusal {
  return refusal("invalid", `This session has no mark ${mark} on the page.`)
}

/** Says which step of several failed, and what was done before it. */
export function failedAt(step: number, action: string, { error }: Refusal): Refusal {
  const before = step === 1 ? "" : step === 2 ? " Step 1 was done." : ` Steps 1 to ${step - 1} were done.`
  return { ok: false, error: { ...error, reason: `Step ${step} (${action}): ${error.reason}${before}` } }
}
