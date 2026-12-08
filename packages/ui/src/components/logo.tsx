import type { ComponentProps } from "solid-js"

export const concordeWing = "M3 34 45 8 32 31 19 28Z"
export const concordeTail = "M19 31 30 34 13 42Z"

export function Mark(props: { class?: string }) {
  return (
    <svg class={props.class} data-component="logo-mark" viewBox="0 0 48 48" aria-hidden="true">
      <path d={concordeWing} fill="var(--icon-strong-base)" />
      <path d={concordeTail} fill="var(--icon-base)" />
    </svg>
  )
}

export function Splash(props: Pick<ComponentProps<"svg">, "ref" | "class">) {
  return (
    <svg {...props} data-component="logo-splash" viewBox="0 0 48 48" aria-label="Concorde">
      <path d={concordeWing} fill="var(--icon-strong-base)" />
      <path d={concordeTail} fill="var(--icon-base)" />
    </svg>
  )
}

export function Logo(props: { class?: string }) {
  return (
    <svg class={props.class} viewBox="0 0 210 44" role="img" aria-label="Concorde">
      <path d={concordeWing} fill="var(--icon-strong-base)" />
      <path d={concordeTail} fill="var(--icon-base)" />
      <text x="52" y="33" font-family="var(--font-family-sans)" font-size="31" font-weight="600" fill="var(--icon-strong-base)">Concorde</text>
    </svg>
  )
}
