import { expect, test } from "bun:test"
import { fetch } from "bun"
import { build, createServer } from "vite"
import { icons } from "./vite.icons"
import manifest from "./manifest.json" with { type: "json" }

test("bundles Concorde app icons", async () => {
  const result = await build({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "silent",
    plugins: [
      icons(),
      {
        name: "icons-only-fixture",
        transformIndexHtml: {
          order: "pre",
          handler: (html) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ""),
        },
      },
    ],
    build: { write: false, copyPublicDir: false },
  })

  if (!("output" in result)) throw new Error("Expected a single build output")

  await check(async (path) => {
    const file = result.output.find((file) => `/${file.fileName}` === path)

    if (file?.type !== "asset") throw new Error(`Missing asset: ${path}`)

    return new Uint8Array(Buffer.from(file.source))
  })
})

test("bundles app icons under a base path", async () => {
  const result = await build({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "silent",
    base: "/concorde/",
    plugins: [
      icons(),
      {
        name: "icons-only-fixture",
        transformIndexHtml: {
          order: "pre",
          handler: (html) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ""),
        },
      },
    ],
    build: { write: false, copyPublicDir: false },
  })

  if (!("output" in result)) throw new Error("Expected a single build output")

  await check(
    async (path) => {
      const file = result.output.find((file) => `/${file.fileName}` === path)

      if (file?.type !== "asset") throw new Error(`Missing asset: ${path}`)

      return new Uint8Array(Buffer.from(file.source))
    },
    "/concorde/",
  )
})

test("serves Concorde app icons", async () => {
  const server = await createServer({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "silent",
    plugins: [icons()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: "127.0.0.1", port: 0, hmr: false, preTransformRequests: false, watch: null },
  })

  try {
    await server.listen()
    const url = server.resolvedUrls?.local[0]

    if (!url) throw new Error("Expected a local URL")

    await check(async (path) => {
      const response = await fetch(new URL(path, url))
      expect(response.status).toBe(200)

      if (path.endsWith(".webmanifest")) expect(response.headers.get("content-type")).toBe("application/manifest+json")

      if (path.endsWith(".png")) expect(response.headers.get("content-type")).toBe("image/png")

      return new Uint8Array(await response.arrayBuffer())
    })
  } finally {
    await server.close()
  }
})

async function check(read: (path: string) => Promise<Uint8Array>, base = "/") {
  const html = new TextDecoder().decode(await read("/index.html"))
  const actual: typeof manifest = JSON.parse(new TextDecoder().decode(await read("/site.webmanifest")))
  expect(actual.icons.some((icon) => icon.purpose === "maskable")).toBe(true)
  expect(actual).toEqual({
    ...manifest,
    name: "Concorde",
    id: base,
    start_url: base,
    scope: base,
    icons: manifest.icons.map((icon) => ({ ...icon, src: `${base}icons/concorde${icon.src}` })),
  })
  expect(html).toContain(`href="${base}icons/concorde/favicon.ico"`)
  expect(html).toContain(`href="${base}icons/concorde/apple-touch-icon.png"`)
  expect(html).toContain(`href="${base}site.webmanifest"`)
  expect(html).not.toContain("%CONCORDE_")

  const ico = await Bun.file(new URL("../desktop/icons/concorde/icon.ico", import.meta.url)).bytes()
  expect(await read("/favicon.ico")).toEqual(ico)
  expect(await read("/icons/concorde/favicon.ico")).toEqual(ico)

  for (const [name, size] of [
    ["apple-touch-icon.png", 180],
    ["web-app-manifest-192x192.png", 192],
    ["web-app-manifest-512x512.png", 512],
    ["web-app-manifest-maskable.png", 512],
  ] as const) {
    const bytes = await read(`/icons/concorde/${name}`)
    expect(bytes).toEqual(await Bun.file(new URL(`../ui/src/assets/favicon/${name}`, import.meta.url)).bytes())
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(16)).toBe(size)
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(20)).toBe(size)
  }
}
