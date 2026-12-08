import { lazy } from "solid-js"
import { useDialog } from "@opencode/ui/context/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useCommand, type CommandOption } from "./command"

export const exportLogsCommand = { id: "logs.export" }
export const documentationCommand = { id: "documentation.open" }

const Documentation = lazy(() => import("./documentation"))

export function DesktopCommands() {
  const command = useCommand()
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()

  command.register("desktop", () => {
    const commands: CommandOption[] = []

    commands.push({
      ...documentationCommand,
      title: language.t("desktop.menu.documentation"),
      category: language.t("desktop.menu.help"),
      onSelect: () => void dialog.show(() => <Documentation />),
    })

    if (platform.platform !== "desktop" || !platform.exportDebugLogs) return commands
    commands.push({
      ...exportLogsCommand,
      title: language.t("command.logs.export"),
      category: language.t("command.category.settings"),
      onSelect: () => void platform.exportDebugLogs?.(),
    })

    return commands
  })

  return null
}
