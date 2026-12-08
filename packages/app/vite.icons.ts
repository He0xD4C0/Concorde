import { readFileSync } from "node:fs"
import type { Plugin } from "vite"
import manifest from "./manifest.json" with { type: "json" }

export function icons(): Plugin {
  const prefix = "icons/concorde"
  const desktopIcon = readFileSync(new URL("../desktop/icons/concorde/icon.ico", import.meta.url))

  const iconFiles = [
    { fileName: "favicon.ico", source: desktopIcon, type: "image/x-icon" },
    { fileName: `${prefix}/favicon.ico`, source: desktopIcon, type: "image/x-icon" },
    ...["apple-touch-icon.png", "web-app-manifest-192x192.png", "web-app-manifest-512x512.png", "web-app-manifest-maskable.png"].map((name) => ({
      fileName: `${prefix}/${name}`,
      source: readFileSync(new URL(`../ui/src/assets/favicon/${name}`, import.meta.url)),
      type: "image/png",
    })),
  ]

  // Vite's resolved `base`, such as `/concorde/` for `vite build --base=/concorde/`.
  let base = "/"

  const webManifest = () => ({
    fileName: "site.webmanifest",
    source: JSON.stringify({
      ...manifest,
      id: base,
      start_url: base,
      scope: base,
      icons: manifest.icons.map((icon) => ({ ...icon, src: `${base}${prefix}${icon.src}` })),
    }),
    type: "application/manifest+json",
  })

  const files = () => [...iconFiles, webManifest()]

  return {
    name: "concorde-app:icons",
    configResolved(config) {
      base = config.base
    },
    generateBundle() {
      files().forEach((file) => this.emitFile({ type: "asset", fileName: file.fileName, source: file.source }))
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const file = files().find((file) => `${base}${file.fileName}` === request.url?.split("?")[0])

        if (!file) return next()
        response.setHeader("Content-Type", file.type)
        response.end(file.source)
      })
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html
          .replace("%CONCORDE_FAVICON%", `${base}${prefix}/favicon.ico`)
          .replace("%CONCORDE_APPLE_TOUCH_ICON%", `${base}${prefix}/apple-touch-icon.png`)
      },
    },
  }
}
