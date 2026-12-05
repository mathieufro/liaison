// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHICH LANGUAGE A SHORT TEXT IS WRITTEN IN, told from its function words.
//
// Small on purpose: each language's common function words, counted as whole words. A word that
// more than one language uses ("de", "la", "en", "in", "a") tells nothing and is not counted.
// It answers null rather than guess: too few telling words, or no clear winner. Used for the
// language of the person being answered (agent reply-language.ts) and, as data, for the
// language a mail conversation's correspondent writes in (mail search and read).

export type TextLanguage = "English" | "French" | "German" | "Spanish" | "Italian" | "Dutch"

const WORDS: Record<TextLanguage, string> = {
  English:
    "the a an and or of to in on for with is are was were be been what which who how why when where my your our their it this that these those do does did can could would should will please i you we they me us not no yes have has from at by as if every",
  French:
    "le la les un une des et ou de du au aux en dans sur pour avec est sont était être quoi quel quelle quels quelles qui comment pourquoi quand où mon ma mes ton ta tes notre nos votre vos leur leurs ce cet cette ces fais fait peux peut pouvez merci je tu nous vous ils elles moi pas oui non ai as avons avez ont que qu il elle on se sa son",
  German:
    "der die das und in ist sind nicht ein eine einen einem dem den des mit für auf zu im ich wir sie ihr es uns unser unsere bitte danke möchten möchte haben hat wird werden kann können sehr auch noch oder aber wie was wann wo warum guten grüßen freundlichen",
  Spanish:
    "el la los las de del en un por para con una es está están son que y o pero como muy más este esta estos estas hola gracias usted ustedes nosotros quiero queremos podemos puede tiene tenemos su sus mi mis al lo le se no sí cuando donde qué cómo saludos",
  Italian:
    "il lo la le gli in a della delle dei degli di da per con una un è sono che e ma come molto più questo questa questi grazie ciao buongiorno vorremmo vorrei possiamo può abbiamo ha non sì quando dove cosa nel nella al alla saluti cordiali",
  Dutch:
    "de het een en van is zijn niet met voor op te in ik wij we jullie u ons onze graag bedankt dank willen wil kunnen kan hebben heeft wordt worden ook nog maar hoe wat wanneer waar waarom deze dit die dat groeten vriendelijke",
}

const LANGUAGES = Object.keys(WORDS) as TextLanguage[]

/** Each language's telling words: those no other language in the table also uses. */
const TELLING: Record<TextLanguage, ReadonlySet<string>> = (() => {
  const seen = new Map<string, number>()
  const sets = LANGUAGES.map((lang) => new Set(WORDS[lang].split(" ")))
  for (const set of sets) for (const w of set) seen.set(w, (seen.get(w) ?? 0) + 1)
  const out = {} as Record<TextLanguage, ReadonlySet<string>>
  LANGUAGES.forEach((lang, i) => {
    out[lang] = new Set([...(sets[i] ?? [])].filter((w) => seen.get(w) === 1))
  })
  return out
})()

/** Minimum telling words before a language is named at all. */
export const TEXT_LANGUAGE_MIN_HITS = 2

export interface TextLanguageEvidence {
  lang: TextLanguage
  hits: number
}

/**
 * The language `text` is written in with its count of telling words, or null when it cannot be
 * told. Mention tokens, inline code and links are stripped first: a pill label or a URL is not
 * anyone's language.
 */
export function textLanguageEvidence(text: string): TextLanguageEvidence | null {
  const cleaned = text
    .replace(/@\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .toLowerCase()
  const words = cleaned.split(/[^\p{L}]+/u).filter(Boolean)
  const scores = LANGUAGES.map((lang) => ({
    lang,
    hits: words.filter((w) => TELLING[lang].has(w)).length,
  }))
  scores.sort((a, b) => b.hits - a.hits)
  const [best, next] = scores
  if (!best || best.hits < TEXT_LANGUAGE_MIN_HITS) return null
  // A clear winner only: twice the runner up.
  if (next && best.hits < next.hits * 2) return null
  return best
}

/** The language `text` is written in, or null when it cannot be told. */
export function guessTextLanguage(text: string): TextLanguage | null {
  return textLanguageEvidence(text)?.lang ?? null
}

/** A locale code's language ("de-AT" is German), or null for one the table does not hold. */
export function localeTextLanguage(locale: string | null | undefined): TextLanguage | null {
  const code = locale?.toLowerCase().split(/[-_]/)[0]
  const byCode: Record<string, TextLanguage> = {
    en: "English",
    fr: "French",
    de: "German",
    es: "Spanish",
    it: "Italian",
    nl: "Dutch",
  }
  return code ? (byCode[code] ?? null) : null
}
