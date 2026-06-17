import { Show } from "solid-js"
import type { MemoryPromotionInfo } from "@opencode-ai/sdk/v2/client"
import { Button } from "@opencode-ai/ui/button"
import { DockPrompt } from "@opencode-ai/ui/dock-prompt"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"

export function SessionMemoryReviewDock(props: {
  proposal: MemoryPromotionInfo
  responding: boolean
  onAccept: () => void
  onReject: () => void
}) {
  const language = useLanguage()

  return (
    <DockPrompt
      kind="permission"
      header={
        <div data-slot="permission-row" data-variant="header">
          <span data-slot="permission-icon">
            <Icon name="bubble-5" size="normal" />
          </span>
          <div data-slot="permission-header-title">{language.t("session.memoryReview.title")}</div>
        </div>
      }
      footer={
        <>
          <div />
          <div data-slot="permission-footer-actions">
            <Button variant="ghost" size="normal" onClick={props.onReject} disabled={props.responding}>
              {language.t("session.memoryReview.reject")}
            </Button>
            <Button variant="primary" size="normal" onClick={props.onAccept} disabled={props.responding}>
              {language.t("session.memoryReview.accept")}
            </Button>
          </div>
        </>
      }
    >
      <div data-slot="permission-row">
        <span data-slot="permission-spacer" aria-hidden="true" />
        <div data-slot="permission-hint">{props.proposal.destination}</div>
      </div>
      <Show when={props.proposal.fact}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div class="text-12-regular text-text-base whitespace-pre-wrap">{props.proposal.fact}</div>
        </div>
      </Show>
      <Show when={props.proposal.source}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div class="text-12-regular text-text-weak whitespace-pre-wrap">{props.proposal.source}</div>
        </div>
      </Show>
    </DockPrompt>
  )
}
