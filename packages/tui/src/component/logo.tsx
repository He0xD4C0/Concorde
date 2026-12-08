import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { Show } from "solid-js"
import { useTheme } from "../context/theme"

export function Logo() {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()

  return (
    <Show when={dimensions().height >= 12}>
      <text fg={theme.text.base} attributes={TextAttributes.BOLD} selectable={false}>
        Concorde
      </text>
    </Show>
  )
}
