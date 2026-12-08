import {
  For,
  Index,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  mapArray,
  on,
  onCleanup,
  onMount,
} from "solid-js"
import { createStore } from "solid-js/store"
import type { SessionError } from "@opencode/schema/session-error"
import { isProviderUpgradeRequired } from "@opencode/session-ui/timeline/projection"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import {
  eventColumns,
  eventFields,
  isAssignment,
  laneSegments,
  sessionEvents,
  windowStart,
  type Lane,
  type TraceEvent,
} from "./events"
import "./view.css"

type Source = { id: string; title: string }
const lanes: Lane[] = ["input", "model", "tools"]
const pageSize = 100

export function SessionTraceSwitch(props: { active?: boolean; approvalPending?: boolean; onChange?: (active: boolean) => void }) {
  const language = useLanguage()
  return (
    <nav class="trace-switch" aria-label={language.t("trace.scope")}>
      <button type="button" aria-pressed={!props.active} disabled={!props.onChange} onClick={() => props.onChange?.(false)}>
        {language.t("trace.chat")}
      </button>
      <button type="button" aria-pressed={!!props.active} disabled={!props.onChange} onClick={() => props.onChange?.(true)}>
        {language.t("trace.title")}
      </button>
      <span aria-live="polite" class="ms-auto text-12-regular">
        <Show when={props.active && props.approvalPending}>{language.t("trace.requestPending")}</Show>
      </span>
    </nav>
  )
}

export function FullToolOutput(props: { sessionID: string; messageID: string; callID: string; legacy?: boolean }) {
  const language = useLanguage()
  const api = useServer().ctx.sdk.api
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const [offsets, setOffsets] = createSignal<number[]>([])
  const read = (offset: number) => api.message.toolOutput(
    { sessionID: props.sessionID, messageID: props.messageID, callID: props.callID, offset },
    { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) },
  )
  const [legacyPage] = createResource(() => props.legacy === true, () => read(0).catch(() => undefined))
  const [page, { refetch }] = createResource(
    () => offsets().at(-1) ?? false,
    async (offset) => {
      try {
        return {
          type: "ready" as const,
          data: (offset === 0 ? legacyPage.latest : undefined) ?? await read(offset),
        }
      } catch {
        return { type: "error" as const }
      }
    },
  )
  const result = () => (page.state === "ready" || page.state === "refreshing" ? page.latest : undefined)
  const output = () => {
    const current = result()
    return current?.type === "ready" ? current.data : undefined
  }
  return (
    <Show when={!props.legacy || legacyPage.latest}>
      <div class="trace-field" aria-busy={page.loading}>
        <Show when={result()?.type === "error"}>
          <p role="alert">{language.t("common.requestFailed")}</p>
        </Show>
        <div class="trace-pages">
          <Show when={offsets().length > 0}>
            <button
              type="button"
              disabled={page.loading || offsets().length < 2}
              onClick={() => setOffsets((all) => all.slice(0, -1))}
            >
              {language.t("trace.prev")}
            </button>
          </Show>
          <button
            type="button"
            disabled={page.loading || output()?.nextOffset === null}
            onClick={() => {
              if (offsets().length === 0) setOffsets([0])
              else if (result()?.type === "error") void refetch()
              else {
                const next = output()?.nextOffset
                if (next != null) setOffsets((all) => [...all, next])
              }
            }}
          >
            {language.t(
              offsets().length === 0 ? "trace.fullOutput" : result()?.type === "error" ? "trace.retry" : "trace.next",
            )}
          </button>
        </div>
        <Show when={page.loading}>
          <span role="status">{language.t("trace.loading")}</span>
        </Show>
        <Show when={output()}>{(data) => <pre>{data().text}</pre>}</Show>
      </div>
    </Show>
  )
}

function History(props: { source: Source }) {
  const language = useLanguage()
  const { ctx } = useServer()
  const messages = ctx.data.session.message
  const connected = () => ctx.sdk.connection.status() === "connected"
  const [older, setOlder] = createSignal(false)
  const [olderError, setOlderError] = createSignal("")
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const [load, { refetch }] = createResource(
    () => connected() ? props.source.id : undefined,
    async (id) => {
      try {
        await messages.sync(id)
        return ""
      } catch (error) {
        return error instanceof Error ? error.message : language.t("common.requestFailed")
      }
    },
    { initialValue: "" },
  )
  const more = async () => {
    if (!connected() || older() || load.loading) return
    setOlder(true)
    setOlderError("")
    try {
      await messages.loadMore(props.source.id, { signal: controller.signal })
    } catch (error) {
      if (!controller.signal.aborted)
        setOlderError(error instanceof Error ? error.message : language.t("common.requestFailed"))
    } finally {
      if (!controller.signal.aborted) setOlder(false)
    }
  }
  return (
    <Show when={load.loading || older() || load.latest || olderError() || messages.more(props.source.id)}>
      <div class="trace-history">
        <Show when={load.latest || olderError()}>
          <span role="alert">{load.latest || olderError()}</span>
        </Show>
        <button
          type="button"
          disabled={!connected() || load.loading || older()}
          onClick={() => {
            if (load.latest) void refetch()
            else void more()
          }}
        >
          {props.source.title} ·{" "}
          {language.t(load.loading || older() ? "trace.loading" : load.latest || olderError() ? "trace.retry" : "trace.older")}
        </button>
      </div>
    </Show>
  )
}

export function Trajectory(props: {
  id: string
  childrenSessions: readonly { id: string; title?: string }[]
  executor: boolean
}) {
  const language = useLanguage()
  const data = useServer().ctx.data.session
  const [view, setView] = createStore({
    query: "",
    scope: "",
    selected: "",
    anchor: "",
    columns: 90,
    scale: "sequence" as "sequence" | "time",
  })
  const sources = createMemo<Source[]>(() => [
    { id: props.id, title: language.t(props.executor ? "trace.executor" : "trace.primary") },
    ...props.childrenSessions.map((child) => ({ id: child.id, title: child.title || child.id })),
  ])
  const owners = createMemo(() => new Map(sources().map((s) => [s.id, s.title])))
  const errorMessage = (error: SessionError.Error) => {
    if (isProviderUpgradeRequired(error)) return language.t("ui.sessionTurn.providerUpgradeRequired")
    if (error.type === "provider.free-limit") return language.t("session.freeLimit.title")
    return error.message
  }
  const events = createMemo(() =>
    sources()
      .filter((s) => !view.scope || s.id === view.scope)
      .flatMap((s) =>
        sessionEvents(
          s.id,
          data.message.list(s.id).filter((m) => !data.input.has(s.id, m.id)),
          errorMessage,
        ),
      )
      .sort((a, b) => a.start - b.start),
  )
  const kind = (event: TraceEvent) =>
    event.kind === "user" && (props.executor || event.sessionID !== props.id)
      ? language.t(isAssignment(event.message) ? "trace.instruction" : "trace.childInput")
      : language.t(`trace.kind.${event.kind}`)
  const term = createMemo(() => view.query.trim().toLocaleLowerCase())
  const allByKey = createMemo(() => new Map(events().map((event) => [event.key, event])))
  // Key the index by recorded identity. When a streaming record changes, only its own
  // arguments and result need serializing again. Release the index when the search closes.
  const indexed = mapArray(
    () => (term() ? [...allByKey().keys()] : []),
    (key) => {
      const row = createMemo(() => allByKey().get(key), undefined, {
        equals: (a, b) =>
          a?.message === b?.message && a?.call === b?.call && a?.summary === b?.summary && a?.status === b?.status,
      })
      const text = createMemo(() => {
        const event = row()
        return event
          ? [
              kind(event),
              event.summary,
              owners().get(event.sessionID),
              language.t(`trace.status.${event.status}`),
              ...eventFields(event).map((field) => field.value),
            ]
              .join("\n")
              .toLocaleLowerCase()
          : ""
      })
      const matches = createMemo(() => text().includes(term()))
      return { key, matches }
    },
  )
  const filtered = createMemo(() => {
    if (!term()) {
      indexed()
      return events()
    }
    return indexed()
      .filter((entry) => entry.matches())
      .map((entry) => allByKey().get(entry.key)!)
  })
  const byKey = createMemo(() => new Map(filtered().map((event) => [event.key, event])))
  const selected = createMemo(() => byKey().get(view.selected))
  const start = createMemo(() => windowStart(filtered(), view.anchor, pageSize))
  const pageKeys = createMemo(() =>
    filtered()
      .slice(start(), start() + pageSize)
      .map((e) => e.key),
  )
  const columns = createMemo(() => eventColumns(filtered(), view.columns, view.scale))
  const time = createMemo(
    () =>
      new Intl.DateTimeFormat(language.intl(), {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }),
  )
  const fullTime = createMemo(
    () =>
      new Intl.DateTimeFormat(language.intl(), {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
        hour12: false,
      }),
  )
  const owner = (event: TraceEvent) => owners().get(event.sessionID)
  let map!: HTMLDivElement
  let list!: HTMLDivElement
  const pin = () => {
    if (!view.anchor && pageKeys().length) setView("anchor", pageKeys()[0])
  }
  const go = (index: number) => {
    setView({
      anchor: index + pageSize >= filtered().length ? "" : (filtered()[Math.max(0, index)]?.key ?? ""),
      selected: "",
    })
    if (view.anchor) list.scrollTop = 0
    else
      queueMicrotask(() => {
        if (list) list.scrollTop = list.scrollHeight
      })
  }
  createEffect(
    on(
      () => [pageKeys().at(-1), view.anchor],
      () => {
        if (!view.anchor)
          queueMicrotask(() => {
            if (list && !view.anchor) list.scrollTop = list.scrollHeight
          })
      },
    ),
  )
  onMount(() => {
    const resize = new ResizeObserver(([entry]) =>
      setView("columns", Math.max(8, Math.floor((entry.contentRect.width - 80) / 7))),
    )
    resize.observe(map)
    onCleanup(() => resize.disconnect())
  })
  const pick = (key: string, focus = false) => {
    const index = filtered().findIndex((e) => e.key === key)
    if (index < 0) return
    const anchor = pageKeys().includes(key)
      ? pageKeys()[0]
      : filtered()[Math.max(0, index - Math.floor(pageSize / 2))].key
    setView({ selected: key, anchor })
    queueMicrotask(() => {
      const row = list?.querySelector<HTMLElement>('[aria-selected="true"]')
      row?.scrollIntoView({ block: "nearest", inline: "nearest" })
      if (focus) row?.focus({ preventScroll: true })
    })
  }
  createEffect(
    on(
      () => [view.query, view.scope],
      () => setView({ selected: "", anchor: "" }),
      { defer: true },
    ),
  )
  const step = (key: string, event: KeyboardEvent) => {
    const rows = filtered()
    const i = rows.findIndex((row) => row.key === key)
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    if (rows[next]) pick(rows[next].key, true)
  }
  const details = createMemo(() => {
    const event = selected()
    return event ? eventFields(event, errorMessage) : []
  })
  return (
    <section class="session-trace" aria-label={language.t("trace.title")}>
      <div class="trace-toolbar">
        <label class="trace-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            aria-label={language.t("trace.search")}
            placeholder={language.t("trace.search")}
            value={view.query}
            onInput={(e) => setView("query", e.currentTarget.value)}
          />
        </label>
        <Show when={sources().length > 1}>
          <select
            aria-label={language.t("trace.scope")}
            value={view.scope}
            onChange={(e) => setView("scope", e.currentTarget.value)}
          >
            <option value="">{language.t("trace.all")}</option>
            <For each={sources()}>{(s) => <option value={s.id}>{s.title}</option>}</For>
          </select>
        </Show>
        <span class="trace-count">{language.t("trace.count", { count: filtered().length })}</span>
        <select
          aria-label={language.t("trace.axis")}
          value={view.scale}
          onChange={(e) => setView("scale", e.currentTarget.value === "time" ? "time" : "sequence")}
        >
          <option value="sequence">{language.t("trace.order")}</option>
          <option value="time">{language.t("trace.wallTime")}</option>
        </select>
      </div>
      <div class="trace-map" ref={map} role="group" aria-label={language.t("trace.axis")}>
        <For each={lanes}>
          {(lane) => (
            <div class="trace-lane" data-lane={lane}>
              <span>{language.t(`trace.lane.${lane}`)}</span>
              <div
                class="trace-track"
                style={{ "grid-template-columns": `repeat(${Math.max(1, columns().length)}, minmax(0, 1fr))` }}
              >
                <Index each={laneSegments(columns(), lane)}>
                  {(segment) => {
                    const keys = () => segment().keys
                    const target = () => keys()[(keys().indexOf(view.selected) + 1) % keys().length]
                    return (
                      <button
                        type="button"
                        tabindex="-1"
                        style={{ "grid-column": `${segment().start + 1} / span ${segment().span}` }}
                        aria-label={byKey().get(target())?.summary || language.t(`trace.lane.${lane}`)}
                        title={byKey().get(target())?.summary || language.t(`trace.lane.${lane}`)}
                        data-selected={keys().includes(view.selected) || undefined}
                        data-error={keys().some((k) => byKey().get(k)?.status === "error") || undefined}
                        onClick={() => pick(target())}
                      />
                    )
                  }}
                </Index>
              </div>
            </div>
          )}
        </For>
        <Show when={view.scale === "time" && filtered().length}>
          <div class="trace-ruler">
            <time>{fullTime().format(filtered()[0].start)}</time>
            <time>
              {fullTime().format(
                filtered().reduce((latest, e) => Math.max(latest, e.end ?? e.start), filtered()[0].start),
              )}
            </time>
          </div>
        </Show>
      </div>
      <div class="trace-history-bar">
        <For each={sources().map((s) => s.id)}>
          {(id) => (
            <History
              source={{
                id,
                get title() {
                  return owners().get(id) ?? id
                },
              }}
            />
          )}
        </For>
      </div>
      <div class="trace-body" data-inspecting={!!selected()}>
        <div class="trace-list-pane">
          <div class="trace-list-head">
            <span>{language.t("trace.order")}</span>
            <span>{language.t("trace.time")}</span>
          </div>
          <div
            class="trace-list"
            ref={list}
            role="listbox"
            aria-label={language.t("trace.order")}
            data-scrollable
            onWheel={(e) => {
              if (e.deltaY < 0) pin()
            }}
            onPointerDown={pin}
            onTouchStart={pin}
          >
            <Show
              when={pageKeys().length}
              fallback={<p class="trace-empty">{language.t(view.query ? "trace.noMatches" : "trace.empty")}</p>}
            >
              <For each={pageKeys()}>
                {(key, index) => {
                  const row = () => byKey().get(key)!
                  return (
                    <button
                      type="button"
                      class="trace-row"
                      role="option"
                      data-lane={row().lane}
                      aria-selected={view.selected === key}
                      tabindex={
                        key === view.selected || (!pageKeys().includes(view.selected) && index() === 0) ? 0 : -1
                      }
                      onClick={() => pick(key)}
                      onKeyDown={(e) => step(key, e)}
                    >
                      <span class="trace-turn">
                        {row().turn
                          ? language.t(
                              row().inputGroup
                                ? "trace.inputGroup"
                                : data.message.more(row().sessionID)
                                  ? "trace.loadedTurn"
                                  : "trace.turn",
                              { n: row().turn },
                            )
                          : "—"}
                      </span>
                      <span class="trace-tag">{kind(row())}</span>
                      <span class="trace-row-main">
                        <span>{row().summary || kind(row())}</span>
                        <small>
                          {owner(row())}
                          <Show when={row().status !== "recorded"}>
                            {" "}
                            · <b data-status={row().status}>{language.t(`trace.status.${row().status}`)}</b>
                          </Show>
                        </small>
                      </span>
                      <time>{time().format(row().start)}</time>
                    </button>
                  )
                }}
              </For>
            </Show>
          </div>
          <Show when={filtered().length > pageSize || view.anchor}>
            <div class="trace-pages">
              <Show when={filtered().length > pageSize}>
                <button type="button" disabled={!start()} onClick={() => go(start() - pageSize)}>
                  {language.t("trace.prev")}
                </button>
                <span>
                  {start() + 1}–{start() + pageKeys().length} / {filtered().length}
                </span>
                <button
                  type="button"
                  disabled={start() + pageSize >= filtered().length}
                  onClick={() => go(start() + pageSize)}
                >
                  {language.t("trace.next")}
                </button>
              </Show>
              <Show when={view.anchor}>
                <button type="button" onClick={() => go(filtered().length)}>
                  {language.t("trace.latest")}
                </button>
              </Show>
            </div>
          </Show>
        </div>
        <Show when={selected()}>
          {(get) => {
            const row = () => get()
            return (
              <aside class="trace-detail" aria-label={language.t("trace.details")} data-scrollable>
                <header>
                  <span class="trace-tag" data-lane={row().lane}>
                    {kind(row())}
                  </span>
                  <button
                    type="button"
                    aria-label={language.t("trace.close")}
                    onClick={() => {
                      list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
                      setView("selected", "")
                    }}
                  >
                    ×
                  </button>
                </header>
                <h3>{row().call?.name || kind(row())}</h3>
                <dl>
                  <dt>{language.t("trace.scope")}</dt>
                  <dd>{owner(row())}</dd>
                  <dt>{language.t("trace.status")}</dt>
                  <dd data-status={row().status}>{language.t(`trace.status.${row().status}`)}</dd>
                  <dt>{language.t("trace.start")}</dt>
                  <dd>{fullTime().format(row().start)}</dd>
                  <Show when={row().call?.time.ran !== undefined}>
                    <dt>{language.t("trace.ran")}</dt>
                    <dd>{fullTime().format(row().call!.time.ran!)}</dd>
                  </Show>
                  <Show when={row().end !== undefined}>
                    <dt>{language.t("trace.end")}</dt>
                    <dd>{fullTime().format(row().end!)}</dd>
                    <dt>{language.t("trace.duration")}</dt>
                    <dd>{(row().end! - row().start).toLocaleString(language.intl())} ms</dd>
                  </Show>
                </dl>
                <Show
                  when={(() => {
                    const call = row().call
                    if (!call) return undefined
                    const state = call.state
                    if (!("metadata" in state)) return
                    if (state.metadata?.concordeOutputStored === true ||
                      (call.name === "shell" && state.metadata?.truncated === true)) return row().key
                  })()}
                  keyed
                >
                  {(_key) => (
                    <FullToolOutput
                      sessionID={row().sessionID}
                      messageID={row().message.id}
                      callID={row().call!.id}
                      legacy={(() => {
                        const state = row().call!.state
                        return !("metadata" in state) || state.metadata?.concordeOutputStored !== true
                      })()}
                    />
                  )}
                </Show>
                <For each={details()}>
                  {(field) => (
                    <details open={field.label !== "metadata" && field.label !== "reasoning"} class="trace-field">
                      <summary>{language.t(`trace.field.${field.label}`)}</summary>
                      <pre>{field.value}</pre>
                    </details>
                  )}
                </For>
              </aside>
            )
          }}
        </Show>
      </div>
    </section>
  )
}
