// SPDX-License-Identifier: FSL-1.1-ALv2
import type { useI18n } from "~/modules/i18n/i18n-context"

type I18n = ReturnType<typeof useI18n>

/**
 * The in-call notice for guests who will be emailed the summary and transcript. The short form
 * leads with the name so a truncated line still shows who ("Emails summary to Gail Asked, +1");
 * the full sentence is for the tooltip and the accessible label.
 */
export function emailedAfterCallNotice(
  i18n: I18n,
  names: readonly string[],
): { text: string; full: string } {
  const [first = "", ...rest] = names
  const shown =
    rest.length > 0 ? i18n.t("calls.ui.emailedAfterCallMore", { first, count: rest.length }) : first
  return {
    text: i18n.t("calls.ui.emailedAfterCall", { names: shown }),
    full: i18n.t("calls.ui.emailedAfterCallFull", { names: names.join(", ") }),
  }
}
