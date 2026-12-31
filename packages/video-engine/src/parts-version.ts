/**
 * Stands for how the engine makes the parts of a video that Workbench keeps: SHA-256 over the files that make them, and over all
 * that those import. Every part that another version made is made again. `parts-version.test.ts` fails when a file changed, and
 * says the new one.
 */
export const PARTS_VERSION = "de7b87efc60679fa1bef6111bce828cf3d8a0a10c014910ebe77dfd50f1f628c"
