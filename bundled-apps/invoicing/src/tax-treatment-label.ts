// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A document's tax treatment as a person reads it ("EU domestic VAT"), never its stored key
// ("eu_domestic"). The approval cards, the editor and the document page read it here.

const TAX_TREATMENT_LABEL: Record<string, string> = {
  eu_domestic: "EU domestic VAT",
  eu_reverse_charge: "EU reverse charge",
  eu_b2c_oss: "EU distance sale (OSS)",
  eu_export_non_eu: "export outside the EU",
  uk_domestic: "UK domestic VAT",
  uk_export_eu: "UK export to the EU",
  uk_export_non_eu: "UK export outside the EU",
  us_domestic: "US domestic",
  us_export: "US export",
  ambiguous: "to be decided",
  unconfigured: "not classified yet",
}

/** The treatment in words, as it reads inside a sentence; an unknown key reads with spaces. */
export function taxTreatmentWords(treatment: string): string {
  return TAX_TREATMENT_LABEL[treatment] ?? treatment.replace(/_/g, " ")
}

/** The treatment in words, as it reads on its own (a badge, a field): "Export outside the EU". */
export function taxTreatmentLabel(treatment: string): string {
  const words = taxTreatmentWords(treatment)
  return words.charAt(0).toUpperCase() + words.slice(1)
}
