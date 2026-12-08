import { ConfigProvider } from "@opencode/schema/config/provider"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

export class InvalidCompatibleProviderEdit extends Error {}

export function editCompatibleProvider(text: string, edit: ConfigProvider.CompatibleEdit) {
  const url = URL.parse(edit.baseURL)
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new InvalidCompatibleProviderEdit("Enter an HTTP(S) API base URL without credentials, query parameters or a fragment.")
  const errors: ParseError[] = []
  const root = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !root || typeof root !== "object" || Array.isArray(root))
    throw new Error("The provider configuration document contains invalid JSONC.")
  const own = (obj: unknown, key: string) => obj != null && typeof obj === "object" && Object.hasOwn(obj, key)
  const reserved = new Set(["__proto__", "prototype", "constructor"])
  if (reserved.has(edit.id) || edit.models.some((id) => reserved.has(id)))
    throw new InvalidCompatibleProviderEdit("Choose a different provider or model ID.")
  const existing = own(root.providers, edit.id) ? root.providers[edit.id] : undefined
  if (edit.create && existing !== undefined) throw new InvalidCompatibleProviderEdit("This provider ID already exists.")
  if (!edit.create && (!existing || !Object.values(ConfigProvider.compatiblePackages).some((pkg) => pkg === existing.package)))
    throw new InvalidCompatibleProviderEdit("This compatible provider has changed. Reopen provider settings.")
  const models = new Set(edit.models)
  if ([...models].some((id) => !id.trim() || id !== id.trim()))
    throw new InvalidCompatibleProviderEdit("Model IDs must not start or end with whitespace.")
  const path = ["providers", edit.id]
  const set = (keys: string[], value: unknown) => {
    text = applyEdits(text, modify(text, [...path, ...keys], value, { formattingOptions: { tabSize: 2, insertSpaces: true } }))
  }
  set(["name"], edit.name)
  set(["package"], ConfigProvider.compatiblePackages[edit.protocol])
  set(["settings", "baseURL"], edit.baseURL)
  // Stored credentials override this fallback. An unconnected custom endpoint receives no ambient account key.
  if (!own(existing?.settings, "apiKey")) set(["settings", "apiKey"], false)
  for (const id of Object.keys(existing?.models ?? {})) if (!models.has(id)) set(["models", id], undefined)
  for (const id of models) if (!own(existing?.models, id)) set(["models", id], {})
  return text
}
