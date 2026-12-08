import { Component, createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import fuzzysort from "fuzzysort"
import type { ExperimentalMcpAddInput, McpServer } from "@opencode/client/promise"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { useWorkspaceLocation } from "@/workspaces/location"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogHeader, DialogTitle, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { ErrorDetails } from "@opencode/ui/error-details"
import { SearchList } from "@opencode/ui/search-list"
import { Switch } from "@opencode/ui/switch"
import { TruncatedText } from "@opencode/ui/truncated-text"
import { useLanguage } from "@/runtime/i18n/language"
import { type McpController, useMcpController } from "@/providers/connect/mcp"
import { mcpDetailAttempt, mcpDetailView, mcpRowView } from "@/providers/connect/mcp-machine"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import "@/shell/commands/dialog.css"
import "@/shell/search-list.css"

const statusLabels = {
  connected: "mcp.status.connected",
  failed: "mcp.status.failed",
  needs_auth: "mcp.status.needs_auth",
  disabled: "mcp.status.disabled",
} as const

function McpServerForm(props: { save: AddServer; exists: (name: string) => boolean; close: () => void }) {
  const language = useLanguage()
  const [transport, setTransport] = createSignal<"local" | "remote">("local")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const field = "w-full rounded-sm border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1"
  const submit = async (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault()
    if (busy()) return
    const fields = new FormData(event.currentTarget)
    const value = (key: string) => String(fields.get(key) ?? "")
    const name = value("name").trim()
    if (props.exists(name)) return setError(language.t("concorde.mcp.duplicate"))
    const command = value("executable").trim()
    const url = value("url").trim()
    const validTarget = transport() === "local" ? !!command : URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol)
    if (!name || !validTarget) return setError(language.t("concorde.mcp.invalid"))
    const args = value("arguments").replace(/\r\n/g, "\n").replace(/\n+$/, "")
    const config: ExperimentalMcpAddInput["config"] = transport() === "local"
      ? { type: "local", command: [command, ...(args ? args.split("\n") : [])] }
      : { type: "remote", url }
    setBusy(true)
    setError("")
    try {
      await props.save(name, config)
      props.close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : language.t("common.requestFailed"))
    } finally {
      setBusy(false)
    }
  }
  return <form onSubmit={submit} class="flex flex-col gap-3 p-4">
    <h2>{language.t("concorde.mcp.add")}</h2>
    <p>{language.t("concorde.mcp.scope")}</p>
    <label>{language.t("concorde.mcp.name")}<input class={field} name="name" required autofocus /></label>
    <label>{language.t("concorde.mcp.transport")}<select class={field} name="transport" onChange={event => setTransport(event.currentTarget.value === "local" ? "local" : "remote")}><option value="local">stdio</option><option value="remote">Streamable HTTP</option></select></label>
    <Show when={transport() === "local"} fallback={<label>{language.t("concorde.mcp.url")}<input class={field} type="url" name="url" required /></label>}>
      <label>{language.t("concorde.mcp.command")}<input class={field} name="executable" required /></label>
      <label>{language.t("concorde.mcp.arguments")}<textarea class={field} rows={3} name="arguments" /></label>
    </Show>
    <Show when={error()}><p role="alert">{error()}</p></Show>
    <div class="flex justify-end gap-2">
      <Button type="button" variant="ghost" disabled={busy()} onClick={props.close}>{language.t("common.cancel")}</Button>
      <Button type="submit" variant="submit" disabled={busy()}>{language.t("concorde.mcp.add")}</Button>
    </div>
  </form>
}

type Grant = NonNullable<NonNullable<McpServer["toolAccess"]>[number]["grant"]>
type GrantSave = (server: string, tool: string, grant: Grant | null) => Promise<void>
const grantChoices = ["primary-read", "primary-search", "both-read", "executor-read", "executor-write", "executor-command"] as const

function ToolPermissions(props: { servers: McpServer[]; save: GrantSave }) {
  const language = useLanguage()
  const [selected, setSelected] = createSignal("")
  const [chosenTool, setChosenTool] = createSignal("")
  const [draftGrant, setDraftGrant] = createSignal<Grant | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal("")
  const server = () => props.servers.find((item) => item.name === selected()) ?? props.servers[0]
  const tools = () => server()?.toolAccess ?? []
  const tool = () => tools().find((item) => item.name === chosenTool()) ?? tools()[0]
  createEffect(() => {
    const current = tool()
    setDraftGrant(current?.grant ?? null)
  })
  const change = async (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault()
    const target = server()
    const current = tool()
    if (!target || !current || busy()) return
    const grant = draftGrant()
    setBusy(true)
    setFeedback("")
    try {
      await props.save(target.name, current.name, grant)
      setFeedback(language.t("concorde.mcp.saved"))
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : language.t("common.requestFailed"))
    } finally { setBusy(false) }
  }
  return <form onSubmit={change} class="flex flex-col gap-2 p-3"><fieldset disabled={busy()} class="flex flex-col gap-2">
    <legend>{language.t("concorde.mcp.access")}</legend>
    <label>{language.t("concorde.mcp.name")}<select value={server()?.name} onChange={e => { setSelected(e.currentTarget.value); setChosenTool(""); setFeedback("") }}>
      <For each={props.servers}>{item => <option value={item.name}>{item.name}</option>}</For>
    </select></label>
    <Show when={tool()} fallback={<p>{language.t("concorde.mcp.noTools")}</p>}>
      <label>{language.t("concorde.mcp.tool")}<select value={tool()?.name} onChange={e => { setChosenTool(e.currentTarget.value); setFeedback("") }}>
        <For each={tools()}>{item => <option value={item.name}>{item.name}</option>}</For>
      </select></label>
      <label>{language.t("concorde.mcp.roles")}<select name="grant" value={draftGrant() ?? ""} onChange={(event) => {
        const value = event.currentTarget.value
        setDraftGrant(grantChoices.find((item) => item === value) ?? null)
      }}>
        <option value="">{language.t("concorde.mcp.none")}</option>
        <For each={grantChoices}>{item => <option value={item}>{language.t(`concorde.mcp.${item}` as const)}</option>}</For>
      </select></label>
      <p>{language.t("concorde.mcp.trusted")}</p>
      <Button type="submit" variant="submit">{language.t("concorde.mcp.save")}</Button>
    </Show>
    <p role="status">{feedback()}</p>
  </fieldset></form>
}

/** The MCPs dialog for the current workspace. */
export const DialogSelectMcp: Component = () => {
  const sdk = useWorkspaceLocation()

  return <DialogMcp directory={sdk().directory} />
}

/** Lists the MCP servers of `directory`; `server` opens directly on that server's error. */
export const DialogMcp: Component<{ directory: string; server?: string }> = (props) => {
  const data = useData()
  const api = useServerSDK().api
  const mcp = useMcpController(() => props.directory)

  createEffect(() => void data.location.mcp.server.sync({ directory: props.directory }).catch(() => undefined))
  const refresh = (directory: string) => {
    const ref = { directory }
    data.location.mcp.server.invalidate(ref)
    return data.location.mcp.server.sync(ref)
  }

  return (
    <McpDialog
      servers={data.location.mcp.server.list({ directory: props.directory })}
      server={props.server}
      mcp={mcp.controller()}
      onAdd={async (name, config) => {
        const directory = props.directory
        await api.experimental.config.update({ mcpServer: { name, config } })
        await refresh(directory)
      }}
      onGrant={async (server, tool, grant) => {
        const directory = props.directory
        await api.experimental.config.update({ mcpTool: { server, tool, grant } })
        await refresh(directory)
      }}
    />
  )
}

type AddServer = (name: string, config: ExperimentalMcpAddInput["config"]) => Promise<void>

export function McpDialog(props: {
  onAdd?: AddServer
  onGrant?: GrantSave
  servers: McpServer[] | undefined
  server?: string
  mcp: Pick<McpController, "state" | "dispatch" | "onFocus">
}) {
  const language = useLanguage()
  const platform = usePlatform()
  const [query, setQuery] = createSignal("")
  const [adding, setAdding] = createSignal(false)
  const [granting, setGranting] = createSignal(false)

  const servers = createMemo(() => props.servers ?? [])
  const statusOf = (name: string) => servers().find((server) => server.name === name)?.status

  const items = createMemo(() =>
    servers()
      .map((server) => ({ name: server.name, status: server.status.status }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  )

  const results = createMemo(() => {
    const current = query().trim()

    if (!current) return items()

    return fuzzysort
      .go(current, items(), { keys: ["name", "status"] })
      .map((result) => result.obj)
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  // The error view's server, by attempt, so its status follows the list while it shows.
  const target = createMemo(() => mcpDetailAttempt(props.mcp.state()), undefined, {
    equals: (previous, next) => previous?.attempt === next?.attempt,
  })

  const detail = createMemo(() => {
    const current = target()

    return mcpDetailView(props.mcp.state(), current ? statusOf(current.name)?.status : undefined)
  })

  const toggle = (name: string, enabled: boolean) =>
    props.mcp.dispatch({ type: "toggle.requested", name, enabled, status: statusOf(name)?.status })

  // Like the TUI, a failed server's row opens its error; retrying and disabling happen there.
  const select = (name: string) => {
    const status = statusOf(name)

    if (status?.status !== "failed") return toggle(name, status?.status !== "connected")
    props.mcp.dispatch({ type: "detail.opened", name, loaded: true, status, focus: true })
  }

  const back = () => {
    const current = detail()

    if (current) props.mcp.dispatch({ type: "detail.dismissed", attempt: current.attempt })
  }

  const onDetailKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    back()
  }

  const copy = (current: { attempt: number; name: string; error: string }) => {
    const details = language.t("dialog.mcp.error.details", { name: current.name, error: current.error })

    return (platform.writeClipboardText?.(details) ?? navigator.clipboard.writeText(details))
      .then(() => props.mcp.dispatch({ type: "detail.copied", attempt: current.attempt, error: current.error }))
      .catch((error) =>
        showToast({
          variant: "error",
          title: language.t("dialog.mcp.error.copyFailed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      )
  }

  let listRef: HTMLDivElement | undefined
  let backRef: HTMLButtonElement | undefined

  // Opens before the first render, so the dialog mounts on the error and its Back button takes the initial focus.
  const initial = untrack(() => props.server)

  if (initial)
    props.mcp.dispatch({
      type: "detail.opened",
      name: initial,
      loaded: untrack(() => props.servers) !== undefined,
      status: untrack(() => statusOf(initial)),
      focus: false,
    })

  // Follows the shown server's status, which changes here and anywhere else: a reconnect or a removal returns to the
  // list, and a new failure replaces the error in place.
  createEffect(() => {
    const current = target()

    if (!current) return
    const synced = { loaded: props.servers !== undefined, status: statusOf(current.name) }
    untrack(() => props.mcp.dispatch({ type: "server.synced", attempt: current.attempt, ...synced }))
  })

  // The list stays mounted behind the error, so going back keeps the search, the highlight and the scroll.
  createEffect(() =>
    onCleanup(
      props.mcp.onFocus((effect) =>
        requestAnimationFrame(() => {
          if (effect.type === "focus-detail") return backRef?.focus()
          listRef?.querySelector<HTMLInputElement>('[role="combobox"]')?.focus()
        }),
      ),
    ),
  )

  onCleanup(() => {
    const current = untrack(target)

    if (current) props.mcp.dispatch({ type: "detail.closed", attempt: current.attempt })
  })

  return (
    // Like the model picker and the TUI, the list has no visible header; the search field leads.
    <Dialog class="command-palette command-palette-compact search-list-dialog mcp-dialog" size="large" fit>
      <Show
        when={detail()}
        fallback={
          <div class="sr-only">
            <DialogTitle>{language.t("dialog.mcp.title")}</DialogTitle>
          </div>
        }
      >
        {(current) => (
          // Escape steps back to the list, like the TUI, instead of closing the dialog.
          <div class="contents" data-owns-escape onKeyDown={onDetailKeyDown}>
            <DialogHeader>
              <div class="mcp-error-heading">
                <button
                  ref={backRef}
                  type="button"
                  autofocus
                  class="flex size-5 shrink-0 items-center justify-center rounded-sm text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover"
                  onClick={back}
                  aria-label={language.t("common.goBack")}
                >
                  <Icon name="arrow-left" />
                </button>
                <DialogTitleGroup
                  title={
                    <span dir="auto" class="[overflow-wrap:anywhere]">
                      {current().name}
                    </span>
                  }
                  description={language.t("dialog.mcp.error.status")}
                />
              </div>
            </DialogHeader>
            <DialogBody class="search-list-body">
              <ErrorDetails error={current().error}>
                <Button
                  class="error-details-copy"
                  variant="ghost-muted"
                  icon={current().copied ? "check" : "copy"}
                  onClick={() => void copy(current())}
                >
                  {language.t(current().copied ? "common.copied" : "dialog.mcp.error.copy")}
                </Button>
                <Button variant="ghost" disabled={current().busy} onClick={() => toggle(current().name, false)}>
                  {language.t("dialog.mcp.error.disable")}
                </Button>
                <Button variant="neutral" disabled={current().busy} onClick={() => toggle(current().name, true)}>
                  {language.t("common.retry")}
                </Button>
              </ErrorDetails>
            </DialogBody>
          </div>
        )}
      </Show>
      <div class="contents" ref={listRef} style={{ display: detail() ? "none" : undefined }}>
        <DialogBody class="command-palette-body">
          <Show when={!adding()} fallback={<McpServerForm save={props.onAdd!} exists={name => servers().some(server => server.name === name)} close={() => setAdding(false)} />}>
            <Show when={(props.onGrant && servers().length) || props.onAdd}>
              <div class="flex shrink-0 flex-wrap gap-2 px-2 pt-2">
                <Show when={props.onGrant && servers().length}>
                  <Button variant="neutral" onClick={() => setGranting(!granting())}>{language.t("concorde.mcp.access")}</Button>
                </Show>
                <Show when={props.onAdd}>
                  <Button variant="neutral" size="normal" onClick={() => setAdding(true)}>{language.t("concorde.mcp.add")}</Button>
                </Show>
              </div>
            </Show>
            <Show when={granting() && props.onGrant}>
              {(save) => <ToolPermissions servers={servers()} save={save()} />}
            </Show>
          <SearchList
            query={query()}
            onQuery={setQuery}
            placeholder={language.t("dialog.mcp.search.placeholder")}
            items={results()}
            key={(item) => item.name}
            empty={language.t(items().length > 0 ? "dialog.mcp.search.empty" : "dialog.mcp.empty")}
            onSelect={(item) => select(item.name)}
          >
            {(item, row) => {
              const server = () => servers().find((entry) => entry.name === item().name)
              const status = () => server()?.status

              const error = () => {
                const current = status()

                return current?.status === "failed" ? current.error : undefined
              }

              // The switch would start sign-in anyway, so an auth-gated server shows that action instead.
              const signIn = () => status()?.status === "needs_auth" && !!server()?.integrationID

              const view = () => mcpRowView(props.mcp.state(), item().name, status()?.status)
              const busy = () => view().busy

              // The dot shows the status, as in the session's MCP list; the words stay for assistive technology.
              const label = () => {
                const current = status()?.status

                return current && current !== "pending" ? language.t(statusLabels[current]) : undefined
              }

              return (
                <div {...row} data-option-key={item().name} data-status={status()?.status} data-size="compact">
                  <span class="mcp-dialog-lead">
                    <span class="mcp-dialog-status" aria-hidden="true">
                      <span class="mcp-status-dot" data-status={status()?.status} />
                    </span>
                    <TruncatedText text={item().name} class="mcp-dialog-name" />
                  </span>
                  <div class="mcp-trailing" onClick={(event) => event.stopPropagation()}>
                    <Show when={error()}>
                      <Button
                        size="small"
                        variant="ghost-muted"
                        aria-label={language.t("dialog.mcp.error.viewLabel", { name: item().name })}
                        onClick={() => select(item().name)}
                      >
                        {language.t("dialog.mcp.error.view")}
                      </Button>
                    </Show>
                    <Show
                      when={signIn()}
                      fallback={
                        <Switch
                          checked={!!status() && status()?.status !== "disabled"}
                          disabled={view().pending}
                          description={label()}
                          class="[&_[data-slot=switch-description]]:sr-only"
                          onChange={(enabled) => toggle(item().name, enabled)}
                        >
                          <span class="sr-only">{item().name}</span>
                        </Switch>
                      }
                    >
                      <Button
                        size="small"
                        variant="ghost-muted"
                        disabled={busy()}
                        aria-busy={busy()}
                        aria-label={language.t("dialog.mcp.signIn.open", { name: item().name })}
                        onClick={() => toggle(item().name, true)}
                      >
                        {language.t(busy() ? "dialog.mcp.signingIn" : "dialog.mcp.signIn")}
                      </Button>
                    </Show>
                  </div>
                </div>
              )
            }}
          </SearchList>
          </Show>
        </DialogBody>
      </div>
    </Dialog>
  )
}
