import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, link, mkdir, open, readFile, rm } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"

type Call = { sessionID: string; assistantMessageID: string; callID: string }
const digest = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const directory = (data: string, sessionID: string) => path.join(data, "command-transcripts", digest([sessionID]))
const filename = (data: string, call: Call) => path.join(directory(data, call.sessionID), digest([call.assistantMessageID, call.callID]))
const hasCode = (error: unknown, code: string) => !!error && typeof error === "object" && "code" in error && error.code === code

export function archive(data: string, call: Call | undefined, source: string) {
  if (!call) return Effect.void
  return Effect.tryPromise(async () => {
    const target = filename(data, call)
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    try {
      await link(source, target)
    } catch (error) {
      if (hasCode(error, "EEXIST")) return
      await copyFile(source, target, constants.COPYFILE_EXCL)
    }
  }).pipe(Effect.catch(error => Effect.logError("Unable to retain command transcript", { error })))
}

export async function read(data: string, call: Call, offset: number) {
  const handle = await open(filename(data, call), "r").catch(error => {
    if (!hasCode(error, "ENOENT")) throw error
    return undefined
  })
  if (!handle) return
  try {
    const { size } = await handle.stat()
    const buf = Buffer.alloc(Math.min(4100, Math.max(size - offset, 0)))
    const { bytesRead } = await handle.read(buf, 0, buf.length, offset)
    let end = Math.min(4096, bytesRead)
    while (end < bytesRead && (buf[end] & 0xc0) === 0x80) end++
    return { text: buf.toString("utf8", 0, end), total: size, nextOffset: offset + end < size ? offset + end : null }
  } finally {
    await handle.close()
  }
}

export function remove(data: string, sessionID: string) {
  return rm(directory(data, sessionID), { recursive: true, force: true })
}

export function text(data: string, call: Call) {
  return readFile(filename(data, call), "utf8").catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error
    return undefined
  })
}
