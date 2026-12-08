import { ConfigProvider } from "@opencode/schema/config/provider"
import { Button } from "@opencode/ui/button"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useIntegrations } from "@/providers/catalog/integrations"

type Protocol = keyof typeof ConfigProvider.compatiblePackages
const protocols: ReadonlyArray<{ id: Protocol; title: string }> = [
  { id: "chat", title: "Chat Completions" },
  { id: "responses", title: "Responses" },
  { id: "messages", title: "Anthropic Messages" },
  { id: "gemini", title: "Gemini generateContent" },
]
type Draft = { id: string; name: string; protocol: Protocol; baseURL: string; models: string[] }

export function CompatibleProviders(props: {
  directory?: string
  connect: (id: string) => void
  refresh: () => Promise<unknown>
}) {
  const sdk = useServerSDK()
  const language = useLanguage()
  const integrations = useIntegrations(() => props.directory)
  const [items, setItems] = createSignal<Draft[]>([])
  const [taken, setTaken] = createSignal(new Set<string>())
  const [ready, setReady] = createSignal(false)
  const [selection, setSelection] = createSignal<string>()
  const [id, setID] = createSignal("")
  const [name, setName] = createSignal("")
  const [protocol, setProtocol] = createSignal<Protocol>("chat")
  const [url, setURL] = createSignal("")
  const [models, setModels] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [saved, setSaved] = createSignal(false)
  const field = "w-full rounded-sm border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1"
  const hint = (cause: unknown) => cause instanceof Error ? cause.message : language.t("common.requestFailed")

  const edit = (item?: Draft) => {
    setSelection(item?.id ?? "")
    setID(item?.id ?? "")
    setName(item?.name ?? "")
    setProtocol(item?.protocol ?? "chat")
    setURL(item?.baseURL ?? "")
    setModels(item?.models.join("\n") ?? "")
    setError("")
    setSaved(false)
  }
  createEffect(() => {
    const scope = sdk.scope
    const status = sdk.connection.status()
    setSelection(undefined)
    setReady(false)
    setError("")
    if (status !== "connected") return
    const controller = new AbortController()
    let generation = 0
    const load = async () => {
      const request = ++generation
      const entries = await sdk.api.config.get(undefined, { signal: controller.signal })
      if (controller.signal.aborted || generation !== request || sdk.scope !== scope) return
      const ids = new Set<string>()
      const configured = new Map<string, Draft>()
      for (const entry of entries) {
        if (entry.type !== "document") continue
        for (const [id, value] of Object.entries(entry.info.providers ?? {})) {
          ids.add(id)
          if (!entry.writable) continue
          const protocol = protocols.find((option) => ConfigProvider.compatiblePackages[option.id] === value.package)
          if (!protocol || typeof value.settings?.baseURL !== "string") {
            configured.delete(id)
            continue
          }
          configured.set(id, { id, name: value.name || id, baseURL: value.settings.baseURL, protocol: protocol.id, models: Object.keys(value.models ?? {}) })
        }
      }
      setTaken(ids)
      setItems([...configured.values()].sort((a, b) => a.name.localeCompare(b.name)))
      setReady(true)
    }
    const reload = () => { void load().catch((cause) => { if (!controller.signal.aborted) setError(hint(cause)) }) }
    onCleanup(sdk.event.on("config.updated", reload))
    onCleanup(() => controller.abort())
    reload()
  })

  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    if (!ready() || busy()) return
    const provider = id().trim()
    const baseURL = url().trim()
    const parsed = URL.parse(baseURL)
    const ids = [...new Set(models().split(/\r?\n/).map((id) => id.trim()).filter(Boolean))]
    if (!provider || !name().trim() || !ids.length || !parsed || !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username || parsed.password || parsed.search || parsed.hash)
      return setError(language.t("concorde.provider.invalid"))
    if (!selection() && (taken().has(provider) || integrations.list().some((item) => item.id === provider)))
      return setError(language.t("concorde.provider.taken"))
    const draft: Draft = { id: provider, name: name().trim(), protocol: protocol(), baseURL, models: ids }
    setBusy(true)
    setError("")
    setSaved(false)
    try {
      await sdk.api.experimental.config.update({ compatibleProvider: { ...draft, models: [ids[0], ...ids.slice(1)], create: !selection() } })
      setItems((items) => [...items.filter((item) => item.id !== provider), draft].sort((a, b) => a.name.localeCompare(b.name)))
      setTaken((ids) => new Set([...ids, provider]))
      setSelection(provider)
      setSaved(true)
      void props.refresh().catch(() => undefined)
    } catch (cause) {
      setError(hint(cause))
    } finally {
      setBusy(false)
    }
  }
  return <section class="settings-section">
    <h3 class="settings-section-title">{language.t("concorde.provider.title")}</h3>
    <For each={items()}>{(item) => <div class="settings-provider-row">
      <span class="settings-provider-name truncate">{item.name}</span>
      <Button variant="ghost-muted" disabled={busy()} onClick={() => edit(item)}>{language.t("concorde.provider.edit")}</Button>
    </div>}</For>
    <Show when={selection() !== undefined} fallback={
      <Button class="self-start" variant="neutral" icon="plus" disabled={!ready()} onClick={() => edit()}>{language.t("concorde.provider.add")}</Button>
    }>
      <form onSubmit={save} onInput={() => { setSaved(false); setError("") }}>
        <fieldset class="flex flex-col gap-2" disabled={busy()}>
          <label>{language.t("concorde.provider.id")}<input class={field} value={id()} pattern="[a-z0-9][a-z0-9._\-]*" required disabled={!!selection()} onInput={(e) => setID(e.currentTarget.value)} /></label>
          <label>{language.t("concorde.provider.name")}<input class={field} value={name()} required onInput={(e) => setName(e.currentTarget.value)} /></label>
          <label>{language.t("concorde.provider.protocol")}<select class={field} value={protocol()} onChange={(e) => setProtocol(e.currentTarget.value as Protocol)}>
            <For each={protocols}>{(item) => <option value={item.id}>{item.title}</option>}</For>
          </select></label>
          <label>{language.t("concorde.provider.url")}<input class={field} type="url" required value={url()} onInput={(e) => setURL(e.currentTarget.value)} /></label>
          <label>{language.t("concorde.provider.models")}<textarea class={field} rows={3} required value={models()} onInput={(e) => setModels(e.currentTarget.value)} /></label>
          <p>{language.t("concorde.provider.authHint")}</p>
          <div class="flex flex-wrap gap-2">
            <Button type="submit" variant="submit">{language.t("common.save")}</Button>
            <Show when={selection()}>{(selected) => <Button type="button" variant="neutral" onClick={() => props.connect(selected())}>{language.t("concorde.provider.key")}</Button>}</Show>
            <Button type="button" variant="ghost" onClick={() => { setSelection(undefined); setError(""); setSaved(false) }}>{language.t("common.close")}</Button>
          </div>
        </fieldset>
      </form>
    </Show>
    <Show when={saved()}><p role="status">{language.t("concorde.provider.saved")}</p></Show>
    <Show when={error()}><p role="alert">{error()}</p></Show>
  </section>
}
