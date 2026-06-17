import { Show } from "solid-js"
import type { MemoryPromotionInfo } from "@opencode-ai/sdk/v2"
import { useSDK } from "../../context/sdk"
import { SplitBorder } from "../../ui/border"
import { selectedForeground, useTheme } from "../../context/theme"
import { useBindings } from "../../keymap"

export function MemoryReviewPrompt(props: {
  proposal: MemoryPromotionInfo
  sessionID: string
  directory?: string
}) {
  const sdk = useSDK()
  const { theme } = useTheme()

  const refresh = () =>
    sdk.client.v2.session.memory.review
      .list({ sessionID: props.sessionID })
      .catch(() => undefined)

  const accept = () => {
    void sdk.client.v2.session.memory.review
      .accept({
        sessionID: props.sessionID,
        proposalID: props.proposal.id,
      })
      .then(() => refresh())
  }

  const reject = () => {
    void sdk.client.v2.session.memory.review
      .reject({
        sessionID: props.sessionID,
        proposalID: props.proposal.id,
      })
      .then(() => refresh())
  }

  useBindings(() => [
    { key: "a", desc: "Accept memory proposal", group: "Memory", cmd: () => accept() },
    { key: "r", desc: "Reject memory proposal", group: "Memory", cmd: () => reject() },
  ])

  return (
    <box flexDirection="column" gap={1}>
      <SplitBorder title="Project memory proposal" color={selectedForeground(theme)} />
      <text fg={theme.text}>{props.proposal.destination}</text>
      <Show when={props.proposal.fact}>
        <text fg={theme.text}>{props.proposal.fact}</text>
      </Show>
      <Show when={props.proposal.source}>
        <text fg={theme.textMuted}>{props.proposal.source}</text>
      </Show>
      <box flexDirection="row" gap={2}>
        <text fg={theme.primary}>a accept</text>
        <text fg={theme.textMuted}>r reject</text>
      </box>
    </box>
  )
}
