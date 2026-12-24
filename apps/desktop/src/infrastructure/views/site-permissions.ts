import type { ProductDescriptor } from "@workbench/products"
import type { Session } from "electron"

/**
 * What a site may use of this computer: nothing, except that the pages of a product with a video may fill the screen. A
 * frame in such a page may not, nor may the product's sign-in.
 */
export function limitPermissions(session: Session, { origin, fullscreen }: ProductDescriptor): void {
  const allows = (permission: string, asking: string, isMainFrame: boolean) =>
    permission === "fullscreen" && fullscreen === true && isMainFrame && URL.canParse(asking) && new URL(asking).origin === origin
  session.setPermissionRequestHandler((_contents, permission, decide, { requestingUrl, isMainFrame }) => decide(allows(permission, requestingUrl, isMainFrame)))
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin, { isMainFrame }) => allows(permission, requestingOrigin, isMainFrame))
  session.setDevicePermissionHandler(() => false)
}
