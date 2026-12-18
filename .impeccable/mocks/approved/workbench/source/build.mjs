import { build } from "esbuild"
import tailwind from "@tailwindcss/postcss"
import postcss from "postcss"
import { resolve } from "node:path"
import { readFileSync, writeFileSync } from "node:fs"

const repos = resolve("../../../../../..")
const site = resolve(repos,"benevox/src/clients/web")
const read = file => readFileSync(file, "utf8")
const asset = (path, type) => "data:" + type + ";base64," + readFileSync(path).toString("base64")
const geist = asset("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2","font/woff2")
const font = '@font-face{font-family:Geist;font-weight:100 900;font-display:swap;src:url(' + geist + ')}'
const renderer = "apps/desktop/src/renderer"
const mono = [400,500].map(weight => '@font-face{font-family:JetBrains;font-weight:' + weight + ';font-display:swap;src:url(' + asset(resolve(repos,"mentat/src/clients/web/app/fonts/jetbrains-mono-" + weight + ".woff2"),"font/woff2") + ')}').join("")
const labels = [500,600].map(weight => '@font-face{font-family:BarlowSemi;font-weight:' + weight + ';font-display:swap;src:url(' + asset(resolve(repos,"mentat/src/clients/web/app/fonts/barlow-semi-condensed-" + weight + ".woff2"),"font/woff2") + ')}').join("")
const styles = read(site + "/app/globals.css").split('@import "./articles.css"')[0]
  .replace('@import "tailwindcss";','@import "tailwindcss" source(none);')
const previewPath = resolve("preview").replaceAll("\\","/")
const sources = ["../components/ui/*.tsx","../components/studio/videos/video-{filters,table}.tsx","../components/studio/shared/*.tsx",previewPath+"/*.tsx"]
const siteStyles = await postcss([tailwind({base:site,optimize:{minify:true}})]).process(styles+"\n"+sources.map(dir=>'@source "'+dir+'";').join("\n"),{from:site+"/app/globals.css"})
const siteCss = font + siteStyles.css + read("preview/site.css")
const alias = { "@":site, "next/link":resolve("preview/link.tsx"), react:resolve("node_modules/react"), "react-dom":resolve("node_modules/react-dom") }
async function bundle(entry, constants) {
  const built = await build({entryPoints:[entry],alias,bundle:true,write:false,jsx:"automatic",minify:true,legalComments:"inline",
    define:Object.fromEntries(Object.entries({"process.env.NODE_ENV":"production",...constants}).map(([key,v])=>[key,JSON.stringify(v)]))})
  return built.outputFiles[0].text.replace(/<\/script/gi,"<\\/script")
}
const siteScript = await bundle("preview/site.tsx",{})
const page = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Product preview</title><style>'+siteCss+'</style><body><div id="site"></div><script>'+siteScript+'</script></body></html>'
const shellScript = await bundle(renderer+"/workspace.tsx",{
  SITE_HTML:page,
  KYIAKU:asset(resolve(repos,"kyiaku/src/Web/kyiaku-web/app/icon.svg"),"image/svg+xml"),
  MENTAT:asset(resolve(repos,"mentat/src/clients/web/public/brand/mentat-mark-dark.svg"),"image/svg+xml")
})
const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; frame-src about:;"><title>Workbench · Focus</title><style>'+labels+mono+read(renderer+"/theme.css")+'</style></head><body><div id="app"></div><script>'+shellScript+'</script></body></html>'
writeFileSync("../index.html",html.replace(/^[ \t]+$/gm,""))
console.log("Built offline workspace in ../index.html")
