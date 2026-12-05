// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { guessTextLanguage, localeTextLanguage, type TextLanguage } from "./text-language"

describe("text language", () => {
  const cases: Array<[TextLanguage, string]> = [
    [
      "English",
      "Could you let us know whether Thursday works for you? We would like to go through the offer.",
    ],
    [
      "French",
      "Est-ce que jeudi vous convient ? Nous voulons discuter de la proposition avec vous.",
    ],
    [
      "German",
      "Guten Tag, wir möchten das Angebot nächste Woche besprechen. Mit freundlichen Grüßen.",
    ],
    [
      "Spanish",
      "Hola, queremos hablar de la oferta la semana que viene. ¿Les va bien el jueves? Saludos.",
    ],
    [
      "Italian",
      "Buongiorno, vorremmo discutere della proposta la prossima settimana. Grazie, cordiali saluti.",
    ],
    [
      "Dutch",
      "Goedemiddag, wij willen het voorstel graag volgende week bespreken. Met vriendelijke groeten.",
    ],
  ]
  for (const [lang, text] of cases) {
    it(`reads ${lang}`, () => expect(guessTextLanguage(text)).toBe(lang))
  }

  it("answers null on a text too short or with no telling words", () => {
    expect(guessTextLanguage("OK")).toBeNull()
    expect(guessTextLanguage("12 rue de la Paix, 75002")).toBeNull()
    expect(guessTextLanguage("")).toBeNull()
  })

  it("maps a locale code to its language", () => {
    expect(localeTextLanguage("de-AT")).toBe("German")
    expect(localeTextLanguage("nl")).toBe("Dutch")
    expect(localeTextLanguage("pt")).toBeNull()
    expect(localeTextLanguage(null)).toBeNull()
  })
})
