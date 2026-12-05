// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHICH LANGUAGE THIS TURN'S ANSWER IS IN, said per turn.
//
// The stable `## Language` rule ("answer in the language of their message")
// sits thousands of tokens above the message it is about, and a weak model
// weighs it against a history written in another language and loses: asked in
// English in a DM whose earlier exchanges were French, the personal agent
// answered in French, twice. So the tail names the language of THE message
// being answered, when it can be told with confidence, next to the request.
//
// The guess is deliberately small (@liaison/shared text-language.ts): telling
// function words of English, French, German, Spanish, Italian and Dutch,
// counted as whole words. It returns null rather than guess on a short or
// mixed message, and the tail then restates the rule without naming a
// language. The line is about the answer to the person only: a mail or reply
// drafted for a correspondent follows that correspondent, whose language the
// mail tools return as data.

import { localeTextLanguage, type TextLanguage, textLanguageEvidence } from "@liaison/shared"

export type ReplyLanguage = TextLanguage

/**
 * Hits from which one message decides the language on its own, against what
 * the person wrote before. Below it a message is as likely pasted data (a
 * French address: "12 rue de la Paix") as a switch of language, and the
 * person's earlier messages decide.
 */
const DECISIVE_HITS = 4

/** How many of the person's earlier messages the language is read from. */
const EARLIER_MESSAGES_READ = 6

const languageEvidence = textLanguageEvidence

/**
 * The language `text` is written in, or null when it cannot be told: too few
 * function words, or no clear winner. Mention tokens, links and code are
 * stripped first, since a pill label or a URL is not the person's language.
 */
export function guessMessageLanguage(text: string): ReplyLanguage | null {
  return languageEvidence(text)?.lang ?? null
}

/** What else tells the person's language besides the message being answered. */
export interface ReplyLanguageContext {
  /** What the person wrote earlier in this conversation, oldest first. */
  earlierMessages?: readonly string[]
  /**
   * The language the person (or, failing that, their org) chose in Settings,
   * as a locale code ("en", "fr"); null when neither chose one.
   */
  locale?: string | null
}

/**
 * Whether a message carries data whose words are not the person's language:
 * an address, a postcode, an amount, an id. Digits are the tell.
 */
function carriesData(text: string): boolean {
  return /\d/.test(text.replace(/@\[[^\]]*\]\([^)]*\)/g, " "))
}

const localeLanguage = localeTextLanguage

/**
 * The language to answer in: the message itself when it says so clearly; else
 * the language of what the person wrote before; else their locale setting;
 * else the message's own weak guess. Never the language of the data a message
 * carries or a tool returned.
 */
export function replyLanguage(
  messageText: string | null | undefined,
  context: ReplyLanguageContext = {},
): ReplyLanguage | null {
  const current = messageText ? languageEvidence(messageText) : null
  if (current && current.hits >= DECISIVE_HITS) return current.lang
  // A short message that is clearly one language and carries no data (no
  // address, no number) is the person switching: "Oui, fais-le." decides.
  if (current && messageText && !carriesData(messageText)) return current.lang
  const earlierText = (context.earlierMessages ?? []).slice(-EARLIER_MESSAGES_READ).join("\n")
  const earlier = earlierText ? languageEvidence(earlierText) : null
  if (earlier) return earlier.lang
  return localeLanguage(context.locale) ?? current?.lang ?? null
}

/** The per turn tail line. Always present, so the rule is never only far away. */
export function replyLanguageLine(
  messageText: string | null | undefined,
  context: ReplyLanguageContext = {},
): string {
  const lang = replyLanguage(messageText, context)
  if (lang) {
    return `The person you are answering writes in ${lang}: write your answer in ${lang}, even where earlier messages in this conversation, tool results or refusals are in another language. The language of the data (addresses, names, files and tool results) never decides the language of your answer to them (a message you draft for someone else is not that answer).`
  }
  return "Write your answer in the language the person writes in, even where earlier messages in this conversation are in another language. The language of the data (addresses, names, files and tool results) never decides the language of your answer to them (a message you draft for someone else is not that answer)."
}
