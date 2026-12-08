import { Markdown } from "@opencode/session-ui/markdown"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import guide from "../../../../../README.md?raw"

export default function Documentation() {
  const language = useLanguage()

  return (
    <Dialog size="x-large">
      <DialogHeader>
        <DialogTitle>{language.t("desktop.menu.documentation")}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <article lang="zh-CN" tabIndex={0} class="min-h-0 overflow-auto px-5 pb-5" data-scrollable>
          <Markdown text={guide} />
        </article>
      </DialogBody>
    </Dialog>
  )
}
