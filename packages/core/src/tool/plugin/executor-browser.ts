export * as ExecutorBrowser from "./executor-browser.js"

import { existsSync } from "node:fs"
import { join } from "node:path"
import { launch, type Browser, type Page, type SerializedAXNode } from "puppeteer-core"
import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Tool } from "@opencode/schema/tool"
import { Effect, Schema, Stream } from "effect"
import { Session } from "../../session.js"

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Input = Schema.Struct({
  action: Schema.Literals(["navigate", "snapshot", "click", "fill", "screenshot", "close"]),
  url: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(index),
  text: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(index),
})

function executable() {
  const custom = process.env.CONCORDE_BROWSER_EXECUTABLE
  const candidates = process.platform === "win32"
    ? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
        .filter((dir): dir is string => !!dir)
        .flatMap(dir => [join(dir, "Microsoft/Edge/Application/msedge.exe"), join(dir, "Google/Chrome/Application/chrome.exe")])
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/snap/bin/chromium"]
  const found = (custom ? [custom] : candidates).find(file => existsSync(file))
  if (!found) throw new Error("Install Chromium or Edge on the Core host, or set CONCORDE_BROWSER_EXECUTABLE.")
  return found
}

function webAddress(raw: string) {
  const url = new URL(raw)
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
    throw new Error("Use an HTTP(S) address without embedded credentials.")
  return url.href
}

class WorkerWindow {
  browser?: Browser
  page?: Page
  private refs = new Map<number, SerializedAXNode>()
  private nextRef = 1
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()
  private closing?: Promise<void>
  private readonly lifetime = new AbortController()
  private pending = 0
  callers = 0
  retired = false

  enqueue<A>(work: () => Promise<A>) {
    this.pending++
    const run = this.tail.then(work).finally(() => { this.pending-- })
    this.tail = run.catch(() => undefined)
    return run
  }

  get idleAndClosed() {
    return this.callers === 0 && this.pending === 0 && !this.browser
  }

  private clear() {
    this.generation++
    this.refs.clear()
  }

  async close() {
    if (this.closing) return this.closing
    const browser = this.browser
    this.page = undefined
    this.browser = undefined
    this.clear()
    if (browser) {
      this.closing = browser.close().finally(() => { this.closing = undefined })
      await this.closing
    }
  }

  async retire() {
    this.retired = true
    this.lifetime.abort()
    // Closing now also interrupts a navigation already in flight. A launch still
    // waiting for its subprocess sees retired as soon as it resolves.
    await Promise.allSettled([this.close(), this.tail])
  }

  private async open(signal: AbortSignal) {
    if (this.page && !this.page.isClosed() && this.browser?.connected) return this.page
    await this.close()
    if (signal.aborted) throw new Error("Browser action cancelled.")
    const browser = await launch({
      executablePath: executable(), headless: true, pipe: true, timeout: 15000,
      protocolTimeout: 20000, defaultViewport: { width: 1280, height: 800 },
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      signal,
    })
    if (signal.aborted) {
      await browser.close()
      throw new Error("This executor was deleted.")
    }
    this.browser = browser
    try {
      const context = await browser.createBrowserContext({ downloadBehavior: { policy: "deny" } })
      const page = await context.newPage()
      this.page = page
      page.setDefaultTimeout(10000)
      page.setDefaultNavigationTimeout(15000)
      const cdp = await page.createCDPSession()
      await cdp.send("Network.enable")
      await cdp.send("Network.setBlockedURLs", { urls: ["file:*", "filesystem:*", "edge:*", "chrome:*", "chrome-extension:*", "devtools:*", "view-source:*"] })
      await page.setBypassServiceWorker(true)
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) this.clear()
      })
      page.on("popup", pop => { if (pop) void pop.close().catch(() => undefined) })
      page.on("dialog", dialog => { void dialog.dismiss().catch(() => undefined) })
      return page
    } catch (error) {
      await this.close()
      throw error
    }
  }

  private async snapshot(page: Page, offset: number) {
    if (offset === 0 || !this.refs.size) {
      this.refs.clear()
      const generation = this.generation
      const root = await page.accessibility.snapshot({ includeIframes: true })
      if (generation !== this.generation) throw new Error("The page navigated. Take a fresh snapshot.")
      const pending = root ? [root] : []
      while (pending.length) {
        const node = pending.pop()!
        this.refs.set(this.nextRef++, node)
        if (node.children) for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i])
      }
    }
    const entries = Array.from(this.refs.entries()).slice(offset, offset + 100)
    return { content: JSON.stringify({
      url: page.url(), title: await page.title(),
      nodes: entries.map(([ref, n]) => ({ ref, role: n.role, name: n.name, value: n.value, url: n.url, disabled: n.disabled, checked: n.checked })),
      nextOffset: offset + entries.length < this.refs.size ? offset + entries.length : null,
    }) }
  }

  async run(input: typeof Input.Type, signal: AbortSignal): Promise<Tool.Result<undefined>> {
    if (this.retired || signal.aborted) throw new Error("Browser action cancelled.")
    if (input.action === "close") {
      await this.close()
      return { content: "Browser closed." }
    }
    const address = input.action === "navigate" ? webAddress(input.url ?? "") : undefined
    const launchSignal = new AbortController()
    const active = AbortSignal.any([signal, this.lifetime.signal])
    const stop = () => {
      launchSignal.abort()
      void this.close().catch(() => undefined)
    }
    active.addEventListener("abort", stop, { once: true })
    try {
      const page = await this.open(launchSignal.signal)
      if (active.aborted) throw new Error("Browser action cancelled.")
      if (input.action === "navigate") {
        await page.goto(address!, { waitUntil: "domcontentloaded" })
      }
      if (page.url() !== "about:blank") webAddress(page.url())
      if (input.action === "navigate" || input.action === "snapshot") return await this.snapshot(page, input.offset ?? 0)
      if (input.action === "screenshot") {
        const data = await page.screenshot({ type: "png", encoding: "base64" })
        return { content: [{ type: "file", mime: "image/png", name: "browser.png", uri: "data:image/png;base64," + data }] }
      }
      const node = input.ref === undefined ? undefined : this.refs.get(input.ref)
      if (!node) throw new Error("Unknown or stale ref. Take a fresh snapshot.")
      if (node.role === "link" && node.url) webAddress(node.url)
      const element = await node.elementHandle()
      if (!element) throw new Error("No current element at that ref. Take a fresh snapshot.")
      try {
        const locator = element.asLocator().setTimeout(10000)
        if (input.action === "click") await locator.click({ signal: active })
        else {
          if (input.text === undefined) throw new Error("Fill requires text.")
          await locator.fill(input.text, { signal: active })
        }
      } finally {
        await element.dispose()
      }
      const url = page.url()
      if (url !== "about:blank") webAddress(url)
      return { content: JSON.stringify({ url, action: input.action }) }
    } finally {
      active.removeEventListener("abort", stop)
      if (active.aborted) await this.close().catch(() => undefined)
    }
  }
}

export const Plugin = {
  id: "concorde.executor-browser",
  effect: Effect.fn("ExecutorBrowser.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const windows = new Map<Session.ID, WorkerWindow>()
    yield* Effect.addFinalizer(() => Effect.promise(async () => {
      await Promise.allSettled([...windows.values()].map(window => window.retire()))
      windows.clear()
    }))
    yield* ctx.event.subscribe({
      types: ["session.deleted", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"],
    }).pipe(
      Stream.runForEach(event => Effect.promise(async () => {
        const window = windows.get(event.data.sessionID)
        windows.delete(event.data.sessionID)
        if (window) await window.retire().catch(() => undefined)
      })),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* ctx.tool.transform(editor => editor.add({
      name: "executor_browser", options: { codemode: false },
      description: "Control your own headless browser on the Core host. Navigate to HTTP(S), snapshot the accessibility tree (optional offset), click or fill a current ref, capture a PNG screenshot, or close the browser. Use the snapshot URL for links that open another window.",
      input: Input,
      execute: (input, call) => Effect.gen(function* () {
        let window = windows.get(call.sessionID)
        if (!window) {
          if (input.action === "close") return { content: "Browser closed." }
          window = new WorkerWindow()
          windows.set(call.sessionID, window)
        }
        const owned = window
        owned.callers++
        const forgetClosed = () => {
          if (owned.idleAndClosed && windows.get(call.sessionID) === owned) windows.delete(call.sessionID)
        }
        return yield* Effect.gen(function* () {
          const session = yield* sessions.get(call.sessionID)
          if (!session.parentID) return yield* new ToolFailure({ message: "Only executors can control a browser." })
          return yield* Effect.tryPromise({
            try: signal => owned.enqueue(() => owned.run(input, signal)).finally(forgetClosed),
            catch: error => new ToolFailure({ message: error instanceof Error ? error.message : "Browser action failed.", error }),
          })
        }).pipe(Effect.ensuring(Effect.sync(() => {
          owned.callers--
          forgetClosed()
        })))
      }).pipe(Effect.mapError(error => error instanceof ToolFailure ? error : new ToolFailure({ message: "Executor session unavailable.", error }))),
    })).pipe(Effect.orDie)
  }),
}
