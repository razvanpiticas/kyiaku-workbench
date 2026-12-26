/**
 * Stands for how the engine makes the parts of a video that Workbench keeps: SHA-256 over the files that make them, and over all
 * that those import. Every part that another version made is made again. `parts-version.test.ts` fails when a file changed, and
 * says the new one.
 */
export const PARTS_VERSION = "e7a995ee3a64fef29c124dbf5a7cbd4b212936b89b0ecf9900168eafa07f2471"
