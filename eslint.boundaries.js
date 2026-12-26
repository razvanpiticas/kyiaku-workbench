import { isBuiltin } from "node:module"
import { dirname, relative, resolve, sep } from "node:path"

/**
 * What a folder may import. `layers` are the folders of the same program, `packages` the other workspace
 * packages. A missing list allows all of them. `node`, `electron` and `npm` allow code from outside.
 */
const LAYERS = {
  domain: {
    layers: ["domain"], packages: [], node: false, electron: false, npm: false,
    message: "Domain code depends only on other domain code.",
  },
  application: {
    layers: ["domain", "application"], packages: ["@workbench/contracts"], node: false, electron: false, npm: true,
    message: "Application code depends on the domain, contracts and its own ports.",
  },
  infrastructure: {
    layers: ["domain", "application", "infrastructure"], node: true, electron: true, npm: true,
    message: "Infrastructure implements application ports.",
  },
  presentation: {
    layers: ["application", "presentation"], packages: ["@workbench/contracts"], node: true, electron: true, npm: true,
    message: "Presentation calls application entry points with wire contracts.",
  },
  composition: {
    layers: ["application", "infrastructure", "presentation", "composition"], node: true, electron: true, npm: true,
    message: "The parts of the composition root put the layers together and hold no rules.",
  },
  preload: {
    layers: ["preload"], packages: ["@workbench/contracts"], node: false, electron: true, npm: true,
    message: "The bridge knows only safe contracts.",
  },
  renderer: {
    layers: ["renderer"], packages: ["@workbench/contracts"], node: false, electron: false, npm: true,
    message: "The window knows only safe contracts.",
  },
}

const ANYWHERE = { node: true, electron: true, npm: true, message: "Another package is imported by its name, not by its path." }

const SHARED = {
  packages: [], node: false, electron: false, npm: true,
  message: "Shared contracts and descriptors stay free of system and application code.",
}

const WORKSPACES = {
  "packages/contracts": SHARED,
  "packages/products": SHARED,
  "packages/programs": {
    packages: ["@workbench/contracts"], node: true, electron: false, npm: true,
    message: "Starting programs and downloading files depends on neither the agents nor the desktop.",
  },
  "packages/video-engine": {
    packages: ["@workbench/contracts", "@workbench/programs"], node: true, electron: false, npm: true,
    message: "Working on video files depends on neither the desktop nor Electron.",
  },
  "packages/agents": {
    packages: ["@workbench/contracts", "@workbench/programs"], node: true, electron: false, npm: true,
    message: "Agent integrations don't depend on the desktop.",
  },
  "apps/helper": {
    packages: ["@workbench/contracts"], node: true, electron: false, npm: true,
    message: "The helper never links desktop or page code.",
  },
}

/** What stands in for something real in tests. No program holds it, and every unit test may use it. */
const TEST_DOUBLES = "tests/fixtures"
const UNIT_TEST = /\.test\.tsx?$/

const WORKSPACE_PACKAGE = /^(@workbench\/[^/]+|workbench-desktop)(\/|$)/

/** Names the workspace of a file, such as apps/desktop, and the folder it has under src. */
function place(path) {
  const [group, name, source, layer] = relative(import.meta.dirname, path).split(sep)
  return { workspace: `${group}/${name}`, layer: source === "src" ? layer : undefined }
}

function allows(limits, file, specifier) {
  if (/^\.{0,2}\//.test(specifier) || /^\.{1,2}$/.test(specifier)) {
    const target = place(resolve(dirname(file), specifier))
    if (target.workspace === TEST_DOUBLES && UNIT_TEST.test(file)) return true
    return target.workspace === place(file).workspace && (!limits.layers || limits.layers.includes(target.layer))
  }
  const workspacePackage = WORKSPACE_PACKAGE.exec(specifier)?.[1]
  if (workspacePackage) return !limits.packages || limits.packages.includes(workspacePackage)
  if (isBuiltin(specifier)) return limits.node
  if (/^electron(\/|$)/.test(specifier)) return limits.electron
  return limits.npm || (specifier === "vitest" && UNIT_TEST.test(file))
}

/** Reads a specifier that is written out. A computed one could name anything. */
function written(source) {
  if (source.type === "Literal") return String(source.value)
  if (source.type === "TemplateLiteral" && source.expressions.length === 0) return source.quasis[0].value.cooked
  return undefined
}

/** Follows each import to the folder or package it reaches, however it is written. */
export const boundaries = {
  create(context) {
    const file = context.filename
    const { workspace, layer } = place(file)
    const limits = [ANYWHERE, WORKSPACES[workspace], workspace.startsWith("apps/") ? LAYERS[layer] : undefined].filter(Boolean)
    const check = node => {
      if (!node.source) return
      const specifier = written(node.source)
      const broken = limits.find(limit => specifier === undefined || !allows(limit, file, specifier))
      if (broken) context.report({ node: node.source, message: broken.message })
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      TSExternalModuleReference: node => check({ source: node.expression }),
    }
  },
}
