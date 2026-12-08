import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Menu } from "@opencode/ui/menu"
import { For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerHealthIndicator } from "@/servers/registry/row"
import { ServerLabel } from "@/servers/registry/label"
import { useServers } from "@/runtime/server/registry"
import { useSettingsSurface } from "@/settings/surface"
import { useSettingsServers, type SettingsServer } from "./inventory"
import { isSettingsServerUnreachable, selectSettingsServerHealth } from "./machine"

export function SettingsHostSelector() {
  const language = useLanguage()
  const surface = useSettingsSurface()
  const servers = useSettingsServers()
  const registry = useServers()
  const selected = surface.server
  const name = (server: SettingsServer) =>
    registry.local(server.connection) ? language.t("settings.host.local") : server.name
  const selectedName = () => {
    const server = selected()
    return server ? name(server) : language.t("settings.host.choose")
  }

  return (
    <Menu placement="bottom-start" gutter={6} modal={false}>
      <Menu.Trigger
        as={Button}
        size="small"
        variant="outline"
        class="settings-server-switcher"
        data-action="settings-server-select"
        aria-label={`${language.t("settings.host.group")} ${selectedName()}`}
      >
        <span class="settings-server-switcher-label">{language.t("settings.host.group")}</span>
        <Show when={selected()} fallback={<span class="settings-server-switcher-name">{selectedName()}</span>}>
          {(server) => (
            <>
              <ServerDot server={server()} />
              <ServerLabel class="settings-server-switcher-name" server={server().connection} name={name(server())} />
            </>
          )}
        </Show>
        <Icon name="chevron-down" class="settings-server-switcher-chevron" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content class="settings-server-switcher-menu" onEscapeKeyDown={(event) => event.stopPropagation()}>
          <Menu.RadioGroup value={selected()?.key ?? ""} onChange={(key) => surface.selectServer(key)}>
            <For each={servers()}>
              {(server) => (
                <Menu.RadioItem value={server.key} closeOnSelect>
                  <ServerDot server={server} />
                  <ServerLabel
                    class="settings-server-switcher-option"
                    server={server.connection}
                    name={name(server)}
                  />
                  <Show when={isSettingsServerUnreachable(server.availability)}>
                    <span class="settings-server-switcher-status">
                      {language.t("settings.server.switcher.unreachable")}
                    </span>
                  </Show>
                </Menu.RadioItem>
              )}
            </For>
          </Menu.RadioGroup>
          <Menu.Separator />
          <Menu.Item onSelect={() => surface.openServers()}>
            <span class="settings-server-switcher-icon">
              <Icon name="server" />
            </span>
            {language.t("settings.server.switcher.manage")}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu>
  )
}

function ServerDot(props: { server: SettingsServer }) {
  return (
    <span class="settings-server-switcher-icon">
      <ServerHealthIndicator health={selectSettingsServerHealth(props.server.availability)} />
    </span>
  )
}
