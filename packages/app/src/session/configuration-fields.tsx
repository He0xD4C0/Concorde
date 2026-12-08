import { createMemo } from "solid-js"
import { ComposerEditorConfiguredSelect } from "@/composer/editor/editor"
import { useModels } from "@/providers/models/models"
import { useLanguage } from "@/runtime/i18n/language"

type ModelRef = { id: string; providerID: string }

const sameModel = "same"
const modelKey = (model: ModelRef) => JSON.stringify([model.providerID, model.id])

export function SessionConfigurationFields(props: {
  access: "workspace" | "full"
  workerModel?: ModelRef
  disabled?: boolean
  onAccess: (mode: "workspace" | "full") => void
  onModel: (model?: ModelRef) => void
}) {
  const models = useModels()
  const language = useLanguage()
  const accessOptions = () => [
    { id: "workspace", label: language.t("concorde.session.workspace") },
    { id: "full", label: language.t("concorde.session.full") },
  ]
  const choices = createMemo(() =>
    models.listed().map((item) => {
      const model = { providerID: item.provider.id, id: item.id }
      return { id: modelKey(model), label: `${item.provider.name} / ${item.name}`, model }
    }),
  )
  const currentModel = () => props.workerModel ? modelKey(props.workerModel) : sameModel
  const modelOptions = () => {
    const options = [{ id: sameModel, label: language.t("concorde.session.sameModel") }, ...choices()]
    const current = props.workerModel
    if (current && !options.some((option) => option.id === currentModel())) {
      options.push({ id: currentModel(), label: `${current.providerID} / ${current.id}` })
    }
    return options
  }

  return (
    <>
      <ComposerEditorConfiguredSelect
        mobileDrawer
        fitMenuToOptions
        disabled={props.disabled}
        title={language.t("concorde.session.access")}
        control={{
          options: accessOptions,
          current: () => props.access,
          onSelect: (value) => {
            if ((value === "workspace" || value === "full") && value !== props.access) props.onAccess(value)
          },
        }}
      />
      <ComposerEditorConfiguredSelect
        mobileDrawer
        disabled={props.disabled}
        title={language.t("concorde.session.workerModel")}
        control={{
          options: modelOptions,
          current: currentModel,
          onSelect: (value) => {
            if (value === currentModel()) return
            if (value === sameModel) return props.onModel()
            const choice = choices().find((option) => option.id === value)
            if (choice) props.onModel(choice.model)
          },
        }}
      />
    </>
  )
}
