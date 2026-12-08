import { Button } from "@opencode/ui/button"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"

export function SearchSettings() {
  const language = useLanguage()
  const sdk = useServerSDK()
  const [providers, setProviders] = createSignal<ReadonlyArray<{ id: string; name: string }>>([])
  const [choice, setChoice] = createSignal("")
  const [url, setURL] = createSignal("")
  const [ready, setReady] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [saved, setSaved] = createSignal(false)
  const [revision, setRevision] = createSignal(0)
  const field = "w-full rounded-sm border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1"

  createEffect(() => {
    void sdk.scope
    setSaved(false)
    onCleanup(sdk.event.on("config.updated", () => setRevision((value) => value + 1)))
  })

  createEffect(() => {
    const scope = sdk.scope
    const status = sdk.connection.status()
    revision()
    setReady(false)
    setError("")
    if (status !== "connected") return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const request = { signal: controller.signal }
    void Promise.all([sdk.api.config.get(undefined, request), sdk.api.websearch.providers(undefined, request)])
      .then(([entries, available]) => {
        if (controller.signal.aborted || scope !== sdk.scope) return
        const selection = entries.flatMap((entry) =>
          entry.type === "document" && entry.writable && entry.info.websearch !== undefined ? [entry.info.websearch] : [],
        ).at(-1)
        setProviders(available.data.filter((item) => item.id !== "native" && item.id !== "searxng"))
        setChoice(selection === false ? "off" : selection?.provider ?? "")
        setURL(selection ? selection.url ?? "" : "")
        setReady(true)
      }).catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : language.t("common.requestFailed"))
      })
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (!ready() || busy() || !choice()) return
    const selected = choice()
    const base = url().trim()
    if (selected === "searxng") {
      const parsed = URL.parse(base)
      if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
        return setError(language.t("concorde.search.invalid"))
    }
    setBusy(true)
    setError("")
    setSaved(false)
    try {
      await sdk.api.experimental.config.update({
        websearch: selected === "off" ? false : selected === "searxng" ? { provider: selected, url: base } : { provider: selected },
      })
      setSaved(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : language.t("common.requestFailed"))
    } finally {
      setBusy(false)
    }
  }
  return <section class="settings-section">
    <h3 class="settings-section-title">{language.t("concorde.search.title")}</h3>
    <form onSubmit={submit} class="flex flex-col gap-2" onInput={() => { setSaved(false); setError("") }}>
      <label>{language.t("concorde.search.backend")}
        <select class={field} disabled={!ready() || busy()} value={choice()} onChange={(event) => setChoice(event.currentTarget.value)}>
          <option value="" disabled>{language.t("concorde.search.choose")}</option>
          <option value="native">{language.t("concorde.search.native")}</option>
          <option value="searxng">SearXNG</option>
          <optgroup label={language.t("concorde.search.services")}>
            <option value="random">{language.t("session.websearch.any")}</option>
            <For each={providers()}>{(provider) => <option value={provider.id}>{provider.name}</option>}</For>
          </optgroup>
          <option value="off">{language.t("session.websearch.disable")}</option>
        </select>
      </label>
      <Show when={choice() === "native"}><p>{language.t("concorde.search.protocols")}</p></Show>
      <Show when={choice() === "searxng"}><label>{language.t("concorde.search.address")}
        <input class={field} type="url" required disabled={busy()} value={url()} onInput={(event) => setURL(event.currentTarget.value)} />
      </label></Show>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <Show when={saved()}><p role="status">{language.t("concorde.search.saved")}</p></Show>
      <Button type="submit" variant="submit" class="self-start" disabled={!ready() || busy() || !choice()}>{language.t("common.save")}</Button>
    </form>
  </section>
}
