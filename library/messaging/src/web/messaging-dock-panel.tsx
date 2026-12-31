/**
 * The messaging panel (`DockModule.panels`, kind `messaging`): the open conversation's relay
 * bindings, started over per conversation (keyed by Session).
 */
import { DraftPanelEmpty, S, useChatSession } from "@prismshadow/penguin-web/internal";
import { MessagingPanel } from "./messaging-panel";

export function MessagingDockPanel({ active }: { active: boolean }) {
  const { selected } = useChatSession();
  if (!selected) return <DraftPanelEmpty description={S.messaging.draftEmpty} />;
  return <MessagingPanel key={selected.sessionId} sessionId={selected.sessionId} active={active} />;
}
