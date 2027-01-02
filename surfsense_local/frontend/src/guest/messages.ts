import { defineMessages } from "react-intl"
import { intl } from "./intl"

const messages = defineMessages({
  invite: {
    id: "guest_invite_title",
    defaultMessage: "An invitation link is required",
  },
  loading: { id: "guest_loading_status", defaultMessage: "Loading…" },
  unavailable: {
    id: "guest_unavailable_title",
    defaultMessage: "This link is no longer available.",
  },
  password: { id: "guest_password_label", defaultMessage: "Password" },
  unlock: { id: "guest_unlock_button", defaultMessage: "Continue" },
  wrong: {
    id: "guest_wrong_password_error",
    defaultMessage: "Incorrect password.",
  },
  attempts: {
    id: "guest_attempts_error",
    defaultMessage: "Too many attempts. Try again later.",
  },
  sources: { id: "guest_sources_title", defaultMessage: "Sources" },
  back: { id: "guest_read_back_button", defaultMessage: "Back to sources" },
  notPreviewable: {
    id: "guest_read_not_previewable_body",
    defaultMessage: "Not available to view",
  },
  newConversation: {
    id: "guest_new_conversation_button",
    defaultMessage: "New conversation",
  },
  noSources: {
    id: "guest_no_sources_body",
    defaultMessage: "No sources are ready yet.",
  },
  askHidden: {
    id: "guest_ask_hidden_placeholder",
    defaultMessage: "Ask a question",
  },
  excerpt: { id: "guest_excerpt_title", defaultMessage: "Passage" },
  conversations: {
    id: "guest_conversations_title",
    defaultMessage: "Conversations",
  },
  ask: {
    id: "guest_ask_placeholder",
    defaultMessage: "Ask about these sources",
  },
  send: { id: "guest_send_button", defaultMessage: "Send" },
  answering: { id: "guest_answering_status", defaultMessage: "Answering…" },
  researching: {
    id: "guest_researching_status",
    defaultMessage: "Looking into the sources…",
  },
  modeLabel: { id: "guest_mode_label", defaultMessage: "Answer mode" },
  basic: { id: "guest_mode_basic_label", defaultMessage: "Q&A" },
  agentic: { id: "guest_mode_agentic_label", defaultMessage: "Agentic" },
  busy: {
    id: "guest_busy_error",
    defaultMessage: "Busy right now. Try again.",
  },
  quota: {
    id: "guest_quota_error",
    defaultMessage: "The daily question limit has been reached.",
  },
  model: {
    id: "guest_model_error",
    defaultMessage: "Could not answer. Try again.",
  },
  close: { id: "guest_close_button", defaultMessage: "Close" },
  resizePanel: {
    id: "guest_resize_panel_aria",
    defaultMessage: "Resize detail panel",
  },
  citation: { id: "guest_citation_aria", defaultMessage: "Citation" },
  download: { id: "guest_download_button", defaultMessage: "Download" },
  view: { id: "guest_view_button", defaultMessage: "View PDF" },
  failure: {
    id: "guest_failure_error",
    defaultMessage: "Could not load. Try again.",
  },
  retry: { id: "guest_retry_button", defaultMessage: "Try again" },
})
export const t = (key: keyof typeof messages) =>
  intl.formatMessage(messages[key])
