import { useDialog } from "@opencode/ui/context/dialog"
import { createEffect, createMemo, For, on, onCleanup, onMount, Show, Switch, Match, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { useTabs } from "@/shell/tabs/tabs"
import { useGlobal, useServerCtx } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { usePlatform } from "@/runtime/platform/platform"
import { ExtensionPlugins } from "@/runtime/plugin/extension-plugins"
import type { LocalProject } from "@/shell/state/layout"
import { DialogServer } from "@/servers/connect/dialog"
import { LocationProvider } from "@/workspaces/location"
import { SettingsGeneral } from "./general/general"
import { SettingsAppearance } from "./appearance/appearance"
import { experimentalSettingsAvailable, SettingsExperimental } from "./experimental/experimental"
import { SettingsKeybinds } from "./keybinds/keybinds"
import { SettingsNotifications } from "./notifications/notifications"
import { SettingsProviders } from "./providers/providers"
import { SettingsModels } from "./models/models"
import { SettingsServerGeneral, SettingsServerList } from "./servers/servers"
import { SettingsHostSelector } from "./servers/switcher"
import { SettingsServerUnavailable } from "./servers/unavailable"
import { useSettingsServers, useSettingsServersLoaded } from "./servers/inventory"
import { serverPagesConnection } from "./servers/machine"
import { SettingsWorkspaces } from "./workspaces/workspaces"
import { useWorkspacesPrefetch } from "./workspaces/queries"
import { SettingsProjects } from "./workspaces/projects"
import { SettingsExtensions } from "./providers/extensions"
import { SettingsAbout } from "./about/about"
import { SettingsServerDataScope } from "./server-scope"
import { SettingsNavigation, SettingsPanel, type SettingsNavGroup } from "./navigation"
import { SettingsProjectGeneral } from "./workspaces/project"
import { ProjectSettingsExtensions } from "./workspaces/project-extensions"
import { useSettingsSurface } from "./surface"
import { settingsViewRedirect } from "./route"
import { pageIcons, pageLabels } from "./pages"
import { PluginSettingsPages } from "@/runtime/plugin/settings-page-view"
import "@/settings/settings.css"

const rootClientTabs = [
  { value: "general", icon: pageIcons.general, label: "settings.tab.preferences" },
  { value: "appearance", icon: pageIcons.appearance, label: "settings.general.section.appearance" },
  { value: "notifications", icon: pageIcons.notifications, label: "settings.tab.notifications" },
  { value: "shortcuts", icon: pageIcons.shortcuts, label: "settings.tab.shortcuts" },
] as const

const serverTabs = [
  { value: "host-general", icon: pageIcons["host-general"], label: pageLabels["host-general"] },
  { value: "providers", icon: pageIcons.providers, label: "settings.providers.title" },
  { value: "extensions", icon: pageIcons.extensions, label: "settings.tab.extensions" },
  { value: "projects", icon: pageIcons.projects, label: "settings.tab.projects" },
  { value: "workspaces", icon: pageIcons.workspaces, label: "settings.tab.workspaces" },
] as const

// The heading of each per-server page, which its unreachable state keeps.
const serverPages = {
  "host-general": { description: "settings.server.description" },
  providers: { description: "settings.providers.description" },
  extensions: { description: "settings.extensions.description" },
  projects: { description: "settings.projects.description" },
  workspaces: { description: "settings.workspaces.description" },
} as const

const experimentalTab = [
  { value: "experimental", icon: pageIcons.experimental, label: "settings.tab.experimental" },
] as const

const aboutTab = [{ value: "about", icon: pageIcons.about, label: "settings.tab.about" }] as const

const nestedProjectTabs = [
  { value: "general", icon: pageIcons.projects, label: "settings.general.section.general" },
  { value: "workspaces", icon: pageIcons.workspaces, label: "settings.tab.workspaces" },
  { value: "extensions", icon: pageIcons.extensions, label: "settings.tab.extensions" },
] as const

export function SettingsScreen() {
  const surface = useSettingsSurface()
  const dialog = useDialog()
  const servers = useSettingsServers()
  const loaded = useSettingsServersLoaded()
  const global = useGlobal()
  let root: HTMLDivElement | undefined

  onMount(() => {
    root?.focus({ preventScroll: true })
    onCleanup(surface.search.attach(root!))
  })
  createEffect(() => surface.search.sync(surface.view()))
  createEffect(
    on(
      createMemo(() => surface.view().type),
      () =>
        queueMicrotask(() => {
          const target = surface.search.expanded()
            ? root?.querySelector<HTMLInputElement>(".settings-search input")
            : root

          target?.focus({ preventScroll: true })
        }),
      { defer: true },
    ),
  )

  const connection = (key: string) => servers().find((item) => item.key === key)

  const project = (server: ServerConnection.Any, directory: string) =>
    global
      .serverCtx(ServerConnection.key(server))
      ?.projects.list()
      .find((item) => item.worktree === directory)

  const targetServer = createMemo(() => {
    const view = surface.view()

    if (view.type !== "project") return undefined
    const server = connection(view.server)

    return server && serverPagesConnection(server.availability)
  })

  const targetProject = createMemo(() => {
    const view = surface.view()
    const server = targetServer()

    if (view.type !== "project" || !server) return undefined

    return project(server, view.project)
  })

  createEffect(() => {
    const view = surface.view()
    const next = settingsViewRedirect({
      view: view.type === "root" && view.server === undefined ? { ...view, server: surface.sourceServer() } : view,
      loaded: loaded(),
      servers: servers().map((item) => ({ key: item.key, availability: item.availability.status })),
    })

    if (next) surface.replace(next)
  })

  return (
    <div
      ref={root}
      data-testid="settings-screen"
      data-focus-scope
      class="settings-screen"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || dialog.active) return
        event.preventDefault()
        surface.search.escape()
      }}
    >
      <Switch>
        <Match when={surface.view().type === "root"}>
          <RootSettings />
        </Match>
        <Match when={surface.view().type === "project"}>
          <Show when={targetServer()} keyed>
            {(server) => (
              <Show when={targetProject()}>{(project) => <ProjectSettings server={server} project={project()} />}</Show>
            )}
          </Show>
        </Match>
      </Switch>
    </div>
  )
}

function RootSettings() {
  const language = useLanguage()
  const dialog = useDialog()
  const surface = useSettingsSurface()
  const inventory = useSettingsServers()
  const loaded = useSettingsServersLoaded()
  const platform = usePlatform()

  const [state, setState] = createStore<{ worktreeFilterReset: number; modelProvider: string | undefined }>({
    worktreeFilterReset: 0,
    modelProvider: undefined,
  })

  createEffect(on(() => surface.server()?.key, () => setState("modelProvider", undefined), { defer: true }))
  const scopedTabs = [...serverTabs, { value: "models", icon: pageIcons.models, label: pageLabels.models }] as const

  // The selected server while its pages can load; an unreachable one shows its pages' unavailable state instead.
  const reachable = createMemo(() => {
    const entry = surface.server()

    return entry && serverPagesConnection(entry.availability)
  })

  const prefetchWorkspaces = useWorkspacesPrefetch(reachable)
  const activeDirectory = useSettingsDirectory(reachable)
  createEffect(() => {
    const view = surface.view()

    if (view.type !== "root") return

    if (view.tab === "experimental" && !experimentalSettingsAvailable) surface.open("general")
  })

  const editedServer = (previous: string, server: ServerConnection.Any) =>
    surface.serverEdited(previous, ServerConnection.key(server))

  const addServer = () =>
    void dialog.push(() => (
      <DialogServer mode="add" onSave={(server) => surface.openServers(ServerConnection.key(server))} />
    ))

  const pluginTabs = (include: (page: { id: string; group?: "about" }) => boolean) =>
    surface.plugins
      .pages()
      .filter((item) => include(item.value))
      .map((item) => ({ value: item.value.id, icon: item.value.icon ?? pageIcons.extensions, label: item.value.title }))

  const groups = createMemo<SettingsNavGroup[]>(() =>
    [
      {
        label: language.t("settings.host.group"),
        items: serverTabs.map((item) => ({
          ...item,
          label: language.t(item.label),
          onPrefetch: item.value === "workspaces" ? prefetchWorkspaces : undefined,
        })),
      },
      {
        label: language.t("settings.device.group"),
        items: [
          ...rootClientTabs.map((item) => ({ ...item, label: language.t(item.label) })),
          { value: "models", icon: pageIcons.models, label: language.t(pageLabels.models) },
          ...(platform.platform === "desktop"
            ? [{ value: "desktop-plugins", icon: pageIcons["desktop-plugins"], label: language.t(pageLabels["desktop-plugins"]) }]
            : []),
          { value: "servers", icon: pageIcons.servers, label: language.t(pageLabels.servers) },
          ...pluginTabs((page) => !page.group),
          ...pluginTabs((page) => page.group === "about"),
          ...(experimentalSettingsAvailable
            ? experimentalTab.map((item) => ({ ...item, label: language.t(item.label) }))
            : []),
          ...aboutTab.map((item) => ({ ...item, label: language.t(item.label) })),
        ],
      },
    ].filter((group) => group.items.length > 0),
  )

  const change = (value: string) => {
    if (value === "workspaces") setState("worktreeFilterReset", (current) => current + 1)
    surface.select(value)
  }

  return (
    <SettingsNavigation
      value={surface.view().tab}
      groups={groups()}
      backLabel={language.t("settings.backToApp")}
      onBack={() => surface.close()}
      onChange={change}
      hostControl={() => <SettingsHostSelector />}
    >
      <SettingsPanel value="general">
        <SettingsGeneral />
      </SettingsPanel>
      <SettingsPanel value="appearance">
        <SettingsAppearance />
      </SettingsPanel>
      <SettingsPanel value="notifications">
        <SettingsNotifications />
      </SettingsPanel>
      <SettingsPanel value="shortcuts">
        <SettingsKeybinds active={surface.view().tab === "shortcuts"} />
      </SettingsPanel>
      <PluginSettingsPages />
      <Show when={platform.platform === "desktop"}>
        <SettingsPanel value="desktop-plugins">
          <div class="settings-tab-header">
            <h2 class="settings-tab-title">{language.t("settings.device.plugins")}</h2>
            <p class="text-11-regular text-v2-text-text-muted">{language.t("settings.device.pluginsDescription")}</p>
          </div>
          <div class="settings-tab-body">
            <ExtensionPlugins plugins={[]} own />
          </div>
        </SettingsPanel>
      </Show>
      <SettingsPanel value="experimental">
        <SettingsExperimental />
      </SettingsPanel>
      <SettingsPanel value="about" class="settings-about">
        <SettingsAbout active={surface.view().tab === "about"} />
      </SettingsPanel>
      <Show
        when={reachable()}
        keyed
        fallback={
          <Show when={loaded()}>
            <For each={scopedTabs}>
              {(item) => (
                <SettingsPanel value={item.value}>
                  <Show
                    when={surface.server()}
                    fallback={
                      <div class="settings-tab-header">
                        <h2 class="settings-tab-title">{language.t(item.label)}</h2>
                        <p role="status">{language.t("settings.host.choose")}</p>
                      </div>
                    }
                  >
                    {(entry) => (
                      <SettingsServerUnavailable
                        entry={entry()}
                        title={language.t(item.label)}
                        description={language.t(item.value === "models" ? "settings.models.description" : serverPages[item.value].description)}
                        onManage={() => surface.openServers(entry().key)}
                        onServerChange={(server) => editedServer(entry().key, server)}
                      />
                    )}
                  </Show>
                </SettingsPanel>
              )}
            </For>
          </Show>
        }
      >
        {(server) => (
          <SettingsServerDataScope server={server}>
            <SettingsPanel value="host-general">
              <SettingsServerGeneral server={server} name={surface.server()?.name ?? ""} />
            </SettingsPanel>
            <SettingsPanel value="providers">
              <SettingsProviders
                directory={undefined}
                onSelectProvider={(providerID) => {
                  setState("modelProvider", providerID)
                  surface.select("models")
                }}
              />
            </SettingsPanel>
            <SettingsPanel value="models">
              <SettingsModels
                active={surface.view().tab === "models"}
                provider={state.modelProvider}
                hostName={surface.server()?.name}
                onConsumeTarget={() => setState("modelProvider", undefined)}
              />
            </SettingsPanel>
            <SettingsPanel value="extensions">
              <SettingsExtensions
                directory={activeDirectory()}
                subtab={surface.view().subtab}
                onSubtab={(value) => surface.subtab(value)}
              />
            </SettingsPanel>
            <SettingsPanel value="projects">
              <SettingsProjects
                server={server}
                active={surface.view().tab === "projects"}
                onOpenProject={(project) =>
                  surface.openProject({
                    server: ServerConnection.key(server),
                    project: project.worktree,
                  })
                }
              />
            </SettingsPanel>
            <SettingsPanel value="workspaces">
              <SettingsWorkspaces
                activeDirectory={activeDirectory()}
                resetProjectFilter={() => state.worktreeFilterReset}
              />
            </SettingsPanel>
          </SettingsServerDataScope>
        )}
      </Show>
      <SettingsPanel value="servers">
        <SettingsServerList servers={inventory()} onAddServer={addServer} onServerChange={editedServer} />
      </SettingsPanel>
    </SettingsNavigation>
  )
}

function ProjectSettings(props: { server: ServerConnection.Any; project: LocalProject }) {
  const language = useLanguage()
  const surface = useSettingsSurface()
  const activeDirectory = useSettingsDirectory(() => props.server)

  const prefetchWorkspaces = useWorkspacesPrefetch(
    () => props.server,
    () => props.project.id,
  )

  const groups: SettingsNavGroup[] = [
    {
      items: nestedProjectTabs.map((item) => ({
        ...item,
        label: language.t(item.label),
        onPrefetch: item.value === "workspaces" ? prefetchWorkspaces : undefined,
      })),
    },
  ]

  return (
    <SettingsServerDataScope server={props.server} directory={props.project.worktree}>
      <LocationProvider directory={props.project.worktree}>
        <SettingsNavigation
          value={surface.view().tab}
          groups={groups}
          backLabel={language.t("settings.backToProjects")}
          onBack={() => surface.back()}
          onChange={(value) => surface.select(value)}
          hostControl={() => <SettingsHostSelector />}
        >
          <SettingsPanel value="general">
            <SettingsProjectGeneral
              server={props.server}
              project={props.project}
              onOpenServer={() => surface.openServers(ServerConnection.key(props.server))}
            />
          </SettingsPanel>
          <SettingsPanel value="workspaces">
            <SettingsWorkspaces projectID={props.project.id} activeDirectory={activeDirectory()} />
          </SettingsPanel>
          <SettingsPanel value="extensions">
            <ProjectSettingsExtensions subtab={surface.view().subtab} onSubtab={(value) => surface.subtab(value)} />
          </SettingsPanel>
        </SettingsNavigation>
      </LocationProvider>
    </SettingsServerDataScope>
  )
}

function useSettingsDirectory(server: Accessor<ServerConnection.Any | undefined>) {
  const surface = useSettingsSurface()
  const tabs = useTabs()
  const serverCtx = useServerCtx(server)

  return createMemo(() => {
    const current = server()

    if (!current) return undefined
    const key = ServerConnection.key(current)
    const route = surface.route()

    if (route.type === "session" && route.server === key)
      return serverCtx()?.data.session.get(route.sessionId)?.location.directory

    if (route.type !== "draft") return undefined
    const draft = tabs.store.find((item) => item.type === "draft" && item.draftID === route.draftID)

    return draft?.type === "draft" && draft.server === key ? draft.directory : undefined
  })
}
