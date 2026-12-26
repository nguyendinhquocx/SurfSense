import { createIntl, createIntlCache } from "react-intl"
// The compiled catalogs are generated and hold every owner string; this one is filtered at build.
// eslint-disable-next-line no-restricted-imports
import vi from "../../translations/vi.json"

// Stands in for @/i18n/intl in the guest build, so reused viewers do not pull the owner's catalogs.
const locale = navigator.language.toLowerCase().startsWith("en") ? "en" : "vi"
export const intl = createIntl(
  { locale, defaultLocale: "en", messages: locale === "vi" ? vi : undefined },
  createIntlCache()
)
