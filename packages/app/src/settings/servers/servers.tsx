import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { createMemo, For, Show, type Component } from "solid-js"
import { ServerRowMenu } from "@/servers/registry/row-menu"
import { ServerHealthIndicator } from "@/servers/registry/row"
import { PluginServerRow } from "@/servers/registry/plugin-row"
import { AddServerMenu } from "@/servers/registry/add-menu"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useServerCollectionController } from "@/servers/registry/controller"
import { DialogServer } from "@/servers/connect/dialog"
import { SettingsList } from "@/settings/list"
import { ShellSetting } from "@/settings/general/general"
import { createServerShellController } from "@/settings/general/controllers"
import type { SettingsServer } from "./inventory"
import { unauthorizedHttpServer } from "./machine"
import "@/settings/settings.css"

export const SettingsServerGeneral: Component<{ server: ServerConnection.Any; name: string }> = (props) => {
  const language = useLanguage()

  return (
    <>
      <div class="settings-tab-header">
        <h2 class="settings-tab-title">{language.t("settings.host.general")}</h2>
        <p class="text-11-regular text-v2-text-text-muted">
          {language.t("settings.host.generalDescription", { host: props.name })}
        </p>
      </div>
      <div class="settings-tab-body">
        <SettingsList><ServerShell server={props.server} /></SettingsList>
      </div>
    </>
  )
}

export const SettingsServerList: Component<{
  servers: readonly SettingsServer[]
  onAddServer: () => void
  onServerChange: (previous: string, server: ServerConnection.Any) => void
}> = (props) => {
  const language = useLanguage()

  return (
    <>
      <SettingsServersHeader title={language.t("settings.device.connections")} onAddServer={props.onAddServer} />

      <div class="settings-tab-body settings-tab-body--sectioned">
        <For each={props.servers}>
          {(entry) => (
            <section
              class="settings-section settings-server-connection"
              data-component="settings-server-connection"
              aria-label={entry.name}
            >
              <SettingsList>
                <ServerConnectionRow entry={entry} onServerChange={props.onServerChange} />
              </SettingsList>
            </section>
          )}
        </For>
      </div>
    </>
  )
}

function SettingsServersHeader(props: { title: string; onAddServer: () => void }) {
  const language = useLanguage()

  return (
    <div class="settings-tab-header">
      <div class="settings-tab-header-row">
        <div class="flex min-w-0 flex-col gap-1">
          <h2 class="settings-tab-title">{props.title}</h2>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.servers.description")}</span>
        </div>
        <div class="settings-tab-header-actions">
          <AddServerMenu onAddServer={props.onAddServer} />
        </div>
      </div>
    </div>
  )
}

function ServerConnectionRow(props: {
  entry: SettingsServer
  onServerChange: (previous: string, server: ServerConnection.Any) => void
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const controller = useServerCollectionController()
  const health = createMemo(() => controller.collection.health()[props.entry.key])

  const edit = (server: ServerConnection.Http) =>
    void dialog.push(() => (
      <DialogServer mode="edit" server={server} onSave={(next) => props.onServerChange(props.entry.key, next)} />
    ))

  return (
    <Show
      when={props.entry.source?.entry.row ? props.entry.key : undefined}
      keyed
      fallback={
        <Show when={props.entry.connection}>
          {(server) => (
            <div class="settings-servers-row">
              <div class="settings-servers-lead">
                <ServerHealthIndicator health={health()} />
                <div class="settings-servers-copy">
                  <bdi class="settings-servers-name" dir="auto">
                    {props.entry.name}
                  </bdi>
                  <bdi class="settings-servers-meta" dir="ltr">
                    {ServerConnection.http(server())?.url}
                  </bdi>
                </div>
              </div>
              <div class="settings-servers-actions">
                <Show when={unauthorizedHttpServer(props.entry.availability)}>
                  {(http) => (
                    <Button size="small" variant="neutral" onClick={() => edit(http())}>
                      {language.t("server.action.authenticate")}
                    </Button>
                  )}
                </Show>
                <ServerRowMenu server={server()} domain={controller} onEdit={edit} />
              </div>
            </div>
          )}
        </Show>
      }
    >
      {(key) => <PluginServerRow server={key} controller={controller} />}
    </Show>
  )
}

function ServerShell(props: { server: ServerConnection.Any }) {
  const controller = createServerShellController(() => props.server)

  return <ShellSetting controller={controller} />
}
