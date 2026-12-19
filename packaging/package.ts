import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

import { build, type Configuration } from "electron-builder"

import { currentChannel } from "./channel.ts"
import { signRelease } from "./release.ts"
import { linuxBeforeRemove, windowsInstallerHooks } from "./remove.ts"
import { loadSigning, type Signing } from "./signing.ts"

const root = join(import.meta.dirname, "..")
const desktop = join(root, "apps", "desktop")
const artifacts = join(root, "artifacts")
const packages = join(artifacts, "packages")
const generated = join(artifacts, "generated")

/** Reserved by RFC 2606, so a test manifest can never point at a real download. */
const TEST_DOWNLOADS = "https://release.test"
const INSTALLER = /\.(exe|deb|rpm|dmg|zip)$/

function configuration({ windowsCertificate }: Signing): Configuration {
  const { name, appId, productName, executable } = currentChannel
  return {
    appId,
    productName,
    extraMetadata: { name: executable, productName, desktopName: `${executable}.desktop` },
    directories: { output: packages, buildResources: join(import.meta.dirname, "resources") },
    // node-pty is the only package outside the bundle. Only this system's native files are shipped.
    files: [
      "dist/**", "package.json",
      "!node_modules/node-addon-api/**",
      "!node_modules/node-pty/{build,scripts,src,third_party,typings}/**",
      `!node_modules/node-pty/prebuilds/!(${process.platform}-${process.arch})/**`,
      "!**/*.pdb",
    ],
    asarUnpack: ["**/node-pty/**"],
    extraResources: [{ from: join(import.meta.dirname, "resources", "licenses"), to: "licenses" }],
    artifactName: `${executable}-\${version}-\${os}-\${arch}.\${ext}`,
    npmRebuild: false,
    electronFuses: {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      // Playwright starts test packages through the inspector. A released package refuses it.
      enableNodeCliInspectArguments: name === "test",
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    },
    win: {
      target: ["nsis"],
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
      target: ["deb", "rpm"],
      executableName: executable,
      syncDesktopName: true,
      category: "Development",
      maintainer: "Kyiaku",
      synopsis: "Work with an agent beside your product sites",
    },
    // dpkg deletes emptied folders by itself. rpm deletes only folders the package owns.
    deb: { compression: "gz", fpm: linuxPackage("libasound2", "libgbm1") },
    rpm: { compression: "gzip", fpm: [...linuxPackage("alsa-lib", "mesa-libgbm"), "--directories", `/opt/${productName}`] },
    // macOS packages build only on a Mac. This configuration has never run.
    mac: { target: ["dmg"], category: "public.app-category.developer-tools", hardenedRuntime: true },
  }
}

/** Adds the removal hook and the libraries Electron needs beyond electron-builder's own list. */
function linuxPackage(...libraries: string[]): string[] {
  return ["--before-remove", join(generated, "before-remove.sh"), ...libraries.flatMap(library => ["--depends", library])]
}

async function packageWorkbench(): Promise<void> {
  const signing = await loadSigning(currentChannel, join(artifacts, "signing"))
  const downloads = currentChannel.name === "test" ? TEST_DOWNLOADS : process.env["WORKBENCH_DOWNLOADS_URL"]
  if (!downloads) throw new Error("A production package needs WORKBENCH_DOWNLOADS_URL")

  await mkdir(generated, { recursive: true })
  await writeFile(join(generated, "installer.nsh"), windowsInstallerHooks(currentChannel))
  await writeFile(join(generated, "before-remove.sh"), linuxBeforeRemove(currentChannel), { mode: 0o755 })
  const { version } = JSON.parse(await readFile(join(desktop, "package.json"), "utf8")) as { version: string }

  // electron-builder reuses the last Windows program, which holds the integrity hash of the last app.asar.
  await rm(join(packages, ".cache"), { recursive: true, force: true })

  const { platform: os, arch } = process
  if ((os !== "win32" && os !== "darwin" && os !== "linux") || (arch !== "x64" && arch !== "arm64")) {
    throw new Error(`Workbench has no package for ${os}-${arch}`)
  }
  const files = await build({ projectDir: desktop, publish: "never", config: configuration(signing) })
  for (const file of files.filter(candidate => INSTALLER.test(candidate))) {
    const release = await signRelease({ file, version, os, arch, url: `${downloads}/${basename(file)}` }, signing.releaseKey)
    await writeFile(`${file}.release.json`, `${JSON.stringify(release, undefined, 2)}\n`)
    console.log(`Packaged ${file}`)
  }
}

await packageWorkbench()
