import type { ComponentProps } from "solid-js"
import { concordeTail, concordeWing } from "../../components/logo"

export function Wordmark(
  props: Pick<ComponentProps<"svg">, "class"> & { fade?: boolean; muted?: boolean; outline?: boolean },
) {
  return (
    <svg viewBox="0 0 390 96" class={props.class} role="img" aria-label="Concorde">
      <g opacity={props.muted === false ? 1 : 0.6} fill="currentColor">
        <g transform="translate(2 2) scale(1.9)"
          fill={props.outline ? "none" : "currentColor"}
          stroke={props.outline ? "currentColor" : undefined}
          stroke-width={props.outline ? 1 : undefined}
        >
          <path d={concordeWing} pathLength={1} />
          <path d={concordeTail} pathLength={1} />
        </g>
        <text x="105" y="70" font-family="var(--font-family-sans)" font-size="60"
          font-weight="600" opacity={props.fade === false ? 1 : 0.75}
        >
          Concorde
        </text>
      </g>
    </svg>
  )
}
