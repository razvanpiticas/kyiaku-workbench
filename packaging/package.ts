import { createPublicKey } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

import { RELEASE_TRUST_FILE, releaseSchema, VIDEO_TOOLS_FILE, type Release, type ReleaseTrust } from "@workbench/contracts"
import { build, type Configuration, type FileSet } from "electron-builder"

import { currentChannel } from "./channel.ts"
import { folderSize } from "./folder-size.ts"
import { currentLayout } from "./install.ts"
import { linuxAppArmorProfile } from "./linux/install.ts"
import { detachSign, signRpms } from "./linux/sign.ts"
import { latestManifest, signRelease } from "./release.ts"
import { fileStem } from "./release-files.ts"
import { linuxBeforeRemove, windowsInstallerHooks } from "./remove.ts"
import { loadSigning, type Signing } from "./signing.ts"
import { listPersonTools } from "./person-tools/built.ts"
import { readBuiltVideoTools } from "./video-tools/built.ts"
import { signVideoTools } from "./video-tools/list.ts"

const root = join(import.meta.dirname, "..")
const desktop = join(root, "apps", "desktop")
const artifacts = join(root, "artifacts")
const packages = join(artifacts, "packages")
const generated = join(artifacts, "generated")

/** The version of a test package, whichever is declared: older than every release that tests/fixtures/package-updates.ts makes. */
const TEST_VERSION = "0.1.0"

const RELEASED = /\.(exe|deb|rpm|dmg|zip|tar\.gz)$/

/** What one run of the packager makes. */
interface Package {
  readonly version: string
  /** Folder for the results. */
  readonly output: string
  /** An update alone has no installers. */
  readonly installers: boolean
  /** Files that join the program, and the one it starts with. */
  readonly program?: { readonly files: readonly FileSet[], readonly main: string }
}

function configuration(
  { windowsCertificate }: Signing, { version, output, installers, program }: Package, os: Release["os"], arch: Release["arch"],
): Configuration {
  const { appId, productName, executable, scheme, released } = currentChannel
  const update = currentLayout(currentChannel).archive
  return {
    appId,
    productName,
    extraMetadata: { name: executable, version, productName, desktopName: `${executable}.desktop`, ...(program && { main: program.main }) },
    directories: { output, buildResources: join(import.meta.dirname, "resources") },
    // node-pty is the only package outside the bundle. Only this system's native files are shipped.
    files: [
      "dist/**", "package.json",
      "!node_modules/node-addon-api/**",
      "!node_modules/node-pty/{build,scripts,src,third_party,typings}/**",
      `!node_modules/node-pty/prebuilds/!(${process.platform}-${process.arch})/**`,
      "!**/*.pdb",
      ...program?.files ?? [],
    ],
    // Shells start the files of the launcher themselves.
    asarUnpack: ["**/node-pty/**", "dist/launcher/**"],
    extraResources: [{ from: join(import.meta.dirname, "resources", "licenses"), to: "licenses" }],
    // electron-builder's own arch is amd64 or x86_64 in Linux packages, so the build's arch is written in.
    artifactName: `${fileStem(currentChannel, os, arch)}.\${ext}`,
    npmRebuild: false,
    // Written into the `.desktop` file of the Linux packages. On Windows the installed program registers it at its start.
    protocols: [{ name: productName, schemes: [scheme] }],
    electronFuses: {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      // Playwright starts test packages through the inspector. A released package refuses it.
      enableNodeCliInspectArguments: !released,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    },
    win: {
      target: [...installers ? ["nsis"] : [], update],
      ...(windowsCertificate && {
        signtoolOptions: {
          certificateFile: windowsCertificate.file,
          certificatePassword: windowsCertificate.password,
          signingHashAlgorithms: ["sha256"],
        },
      }),
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      packElevateHelper: false,
      deleteAppDataOnUninstall: false,
      include: join(generated, "installer.nsh"),
    },
    linux: {
      target: [...installers ? ["deb", "rpm"] : [], update],
      executableName: executable,
      syncDesktopName: true,
      category: "Development",
      maintainer: "Kyiaku",
      synopsis: "Work with an agent beside your product sites",
    },
    // Ubuntu 24.04 names ALSA libasound2t64. For the old name apt may take a stand-in there, with which Electron can't start.
    // dpkg deletes emptied folders by itself. rpm deletes only folders the package owns.
    deb: { compression: "gz", appArmorProfile: join(generated, "apparmor-profile"), fpm: linuxPackage("libasound2t64 | libasound2", "libgbm1", "libgomp1") },
    rpm: { compression: "gzip", appArmorProfile: join(generated, "apparmor-profile"), fpm: [...linuxPackage("alsa-lib", "mesa-libgbm", "libgomp"), "--directories", `/opt/${productName}`] },
    // macOS packages build only on a Mac. This configuration has never run.
    mac: { target: [...installers ? ["dmg" as const] : [], update], category: "public.app-category.developer-tools", hardenedRuntime: true },
  }
}

/** Adds the removal hook, the libraries Electron needs beyond electron-builder's own list, and the one whisper-cli of the video tools needs. */
function linuxPackage(...libraries: string[]): string[] {
  return ["--before-remove", join(generated, "before-remove.sh"), ...libraries.flatMap(library => ["--depends", library])]
}

/** Packages the built app. Every result gets a signed manifest, and the update also the one members look for. */
export async function packageWorkbench(options: Package): Promise<void> {
  const { platform: os, arch } = process
  if ((os !== "win32" && os !== "darwin" && os !== "linux") || (arch !== "x64" && arch !== "arm64")) {
    throw new Error(`Workbench has no package for ${os}-${arch}`)
  }
  const signing = await loadSigning(currentChannel, join(artifacts, "signing"))
  // The container's released build sets its own address, so its test never reaches the network.
  const downloads = process.env["WORKBENCH_DOWNLOADS_URL"] ?? currentChannel.updates

  await mkdir(generated, { recursive: true })
  await writeFile(join(generated, "installer.nsh"), windowsInstallerHooks(currentChannel))
  await writeFile(join(generated, "before-remove.sh"), linuxBeforeRemove(currentChannel), { mode: 0o755 })
  await writeFile(join(generated, "apparmor-profile"), linuxAppArmorProfile(currentChannel))
  const trust: ReleaseTrust = {
    downloads,
    key: createPublicKey(signing.releaseKey).export({ type: "spki", format: "pem" }).toString(),
    ...(signing.signer && { signer: signing.signer }),
  }
  await writeFile(join(desktop, "dist", "main", RELEASE_TRUST_FILE), JSON.stringify(trust))
  await listVideoTools(signing, os, arch)
  await listPersonTools(desktop, signing.releaseKey, currentChannel.released, os, arch)

  // electron-builder reuses the last Windows program, which holds the integrity hash of the last app.asar.
  await rm(join(options.output, ".cache"), { recursive: true, force: true })

  const { version, output } = options
  const programs: string[] = []
  const files = await build({
    projectDir: desktop, publish: "never",
    config: { ...configuration(signing, options, os, arch), afterPack: ({ appOutDir }) => { programs.push(appOutDir) } },
  })
  const [program, ...others] = programs
  if (program === undefined || others.length > 0) throw new Error("The packager didn't make exactly one program")
  const unpacked = await folderSize(program)
  const released = files.filter(candidate => RELEASED.test(candidate))
  // Signing an rpm changes its bytes, so it comes before the manifest that holds its digest.
  if (signing.gpg) await signRpms(released.filter(file => file.endsWith(".rpm")), signing.gpg)
  const latest = join(output, latestManifest(currentChannel, os, arch))
  for (const file of released) {
    const release = await signRelease({ file, version, os, arch, url: `${downloads}/${basename(file)}`, unpacked }, signing.releaseKey)
    const manifest = `${JSON.stringify(release, undefined, 2)}\n`
    await writeFile(`${file}.release.json`, manifest)
    if (file.endsWith(`.${currentLayout(currentChannel).archive}`)) await writeFile(latest, manifest)
    console.log(`Packaged ${file}`)
  }
  if (signing.gpg) await detachSign([...released, latest], signing.gpg)
}

/**
 * Puts the signed list of the video tools into the program. A released Workbench always has one. A test package has the
 * tools that `pnpm video-tools` made here, and without them it offers none.
 */
async function listVideoTools({ releaseKey }: Signing, os: Release["os"], arch: Release["arch"]): Promise<void> {
  const list = join(desktop, "dist", "main", VIDEO_TOOLS_FILE)
  const built = await readBuiltVideoTools(os, arch)
  if (!built && currentChannel.released) throw new Error("A released Workbench needs the video tools' build beside it in artifacts/video-tools")
  if (built) await writeFile(list, JSON.stringify(signVideoTools(built, releaseKey)))
  else await rm(list, { force: true })
}

/** `node packaging/package.ts [version]`: the release workflow names the version. Without it, a released channel takes the one in apps/desktop/package.json. */
if (import.meta.main) {
  const [named] = process.argv.slice(2)
  const { version: declared } = JSON.parse(await readFile(join(desktop, "package.json"), "utf8")) as { version: string }
  await packageWorkbench({ version: releaseSchema.shape.version.parse(named ?? (currentChannel.released ? declared : TEST_VERSION)), output: packages, installers: true })
}
