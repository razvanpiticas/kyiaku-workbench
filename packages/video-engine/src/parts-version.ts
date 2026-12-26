/**
 * Stands for how the engine makes the parts of a video that Workbench keeps: SHA-256 over the files that make them, and over all
 * that those import. Every part that another version made is made again. `parts-version.test.ts` fails when a file changed, and
 * says the new one.
 */
export const PARTS_VERSION = "f5e2dfca4c98931a614f5bb11ef9a1c325e5ba17f7ce542a69e164cde8646835"
