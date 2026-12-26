import { createIntl, createIntlCache, defineMessages } from 'react-intl'
import vi from '../../translations/vi.json'

const messages = defineMessages({
  invite: { id: 'guest_invite', defaultMessage: 'An invitation link is required' },
  loading: { id: 'guest_loading', defaultMessage: 'Loading…' },
  unavailable: { id: 'guest_unavailable', defaultMessage: 'This link is no longer available.' },
  password: { id: 'guest_password', defaultMessage: 'Password' },
  unlock: { id: 'guest_unlock', defaultMessage: 'Continue' },
  wrong: { id: 'guest_wrong_password', defaultMessage: 'Incorrect password.' },
  attempts: { id: 'guest_attempts', defaultMessage: 'Too many attempts. Try again later.' },
  sources: { id: 'guest_sources', defaultMessage: 'Sources' },
  noSources: { id: 'guest_no_sources', defaultMessage: 'No sources are ready yet.' },
  ask: { id: 'guest_ask', defaultMessage: 'Ask about these sources' },
  send: { id: 'guest_send', defaultMessage: 'Send' },
  answering: { id: 'guest_answering', defaultMessage: 'Answering…' },
  busy: { id: 'guest_busy', defaultMessage: 'Busy right now. Try again.' },
  quota: { id: 'guest_quota', defaultMessage: 'The daily question limit has been reached.' },
  model: { id: 'guest_model_error', defaultMessage: 'Could not answer. Try again.' },
  close: { id: 'guest_close', defaultMessage: 'Close' },
  citation: { id: 'guest_citation', defaultMessage: 'Citation' },
  download: { id: 'guest_download', defaultMessage: 'Download' },
  view: { id: 'guest_view', defaultMessage: 'View PDF' },
  failure: { id: 'guest_failure', defaultMessage: 'Could not load. Try again.' },
  retry: { id: 'guest_retry', defaultMessage: 'Try again' },
})
const locale = navigator.language.toLowerCase().startsWith('en') ? 'en' : 'vi'
const intl = createIntl({ locale, defaultLocale: 'en', messages: locale === 'vi' ? vi : undefined }, createIntlCache())
export const t = (key: keyof typeof messages) => intl.formatMessage(messages[key])
