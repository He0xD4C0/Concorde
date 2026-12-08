import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import path from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { OPENCODE_VERSION } from "../src/version"
import { isolatedEnv } from "./fixture/environment"

test("writes attachment bytes without decoding or adding a newline", async () => {
  await using root = await tmpdir("concorde-cli-api-")
  const attachment = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a, 0x1a, 0x80])
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/api/info")
        return Response.json({ version: OPENCODE_VERSION, urls: [], paths: { tmp: root.path } })
      return new Response(attachment, { headers: { "content-type": "image/png" } })
    },
  })
  const child = Bun.spawn([
    process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"),
    "--server", server.url.href, "api", "GET", "/attachment",
  ], {
    env: isolatedEnv(root.path),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [output, error, exitCode] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
  expect({ error, exitCode }).toEqual({ error: "", exitCode: 0 })
  expect(digest(new Uint8Array(output))).toBe(digest(attachment))
})
