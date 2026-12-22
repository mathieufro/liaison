// SPDX-License-Identifier: FSL-1.1-ALv2
//
// French for the month-end panel, keyed by the English source text (see i18n.ts). Merged into
// FR. Formal "vous", no dash punctuation.
export const MONTH_END_FR: Record<string, string> = {
  "{{n}} same as {{month}}": "{{n}} identiques à {{month}}",
  "{{customer}} waits for a fix: it stays a draft, uses no number and comes back to you once fixed.":
    "{{customer}} attend une correction : il reste un brouillon, ne prend aucun numéro et vous revient une fois corrigé.",
  "Due {{day}}": "Échéance le {{day}}",
  "Due by the payment terms, counted from issue":
    "Échéance selon les conditions de paiement, à partir de l'émission",
  "Period {{from}} to {{to}}": "Période du {{from}} au {{to}}",
  "Decide in Approvals": "Décider dans Approbations",
  "Its card marked Late was rejected, so nothing issues. Change a row, or take one out, and it asks again.":
    "Sa carte En retard a été refusée : rien n'est émis. Modifiez une ligne, ou retirez-en une, et elle redemande.",
  "Its card marked Late is in Approvals: approving it issues these invoices, dated that day. Open a row to change it, or take it out to drop it.":
    "Sa carte marquée En retard est dans Approbations : l'approuver émet ces factures, datées de ce jour. Ouvrez une ligne pour la modifier, ou retirez-la pour l'abandonner.",
  "Every row left needs a fix before it can issue. Fix a row below and a card marked Late asks for it; take it out to drop it, and once no row is left the run closes.":
    "Chaque ligne restante demande une correction avant de pouvoir être émise. Corrigez une ligne ci-dessous et une carte marquée En retard la demande ; retirez-la pour l'abandonner, et le lot se clôt quand il ne reste aucune ligne.",
  "No row is left to decide: the run closes by itself within a day.":
    "Il ne reste aucune ligne à décider : le lot se clôt de lui-même sous un jour.",
  "Needs a fix": "À corriger",
  "It needs a fix before it can issue.": "Elle demande une correction avant de pouvoir être émise.",
  "This row": "Cette ligne",
  "Changed after approval: it waits for this card, the others issue on time.":
    "Modifiée après l'approbation : elle attend cette carte, les autres sont émises à l'heure.",
  "None, taken out": "Aucun, retirée",
  "None until fixed": "Aucun avant correction",
  "On {{day}}": "Le {{day}}",
  "At issue": "À l'émission",
  "a teammate": "un collègue",
  "Changed by a routine": "Modifiée par une routine",
  "Changed by {{name}}'s agent": "Modifiée par l'agent de {{name}}",
  "Changed by {{name}}": "Modifiée par {{name}}",
  "A row": "Une ligne",
  "this month": "ce mois",
  "Approve {{n}}, {{total}}": "Approuver {{n}}, {{total}}",
  "The rows could not be read. The card above still says what approving does.":
    "Les lignes n'ont pas pu être lues. La carte ci-dessus dit toujours ce que fait l'approbation.",
  "This run changed since you opened it.": "Ce lot a changé depuis que vous l'avez ouvert.",
  "{{customer}} added": "{{customer}} ajouté",
  "{{customer}} taken out": "{{customer}} retiré",
  "{{customer}} changed": "{{customer}} modifié",
  "Total you saw: {{before}}, now {{after}}":
    "Total que vous avez vu : {{before}}, maintenant {{after}}",
  "Got it": "Compris",
  "{{n}} invoices to approve, {{total}} incl. VAT": "{{n}} factures à approuver, {{total}} TTC",
  "{{n}} invoice to approve, {{total}} incl. VAT": "{{n}} facture à approuver, {{total}} TTC",
  "Someone who can approve invoices decides this card.":
    "Une personne autorisée à approuver les factures décide de cette carte.",
  "Drafts, no legal numbers yet.": "Brouillons, sans numéro légal pour l'instant.",
  "Everything here can still change: click a row to open it.":
    "Tout peut encore changer ici : cliquez sur une ligne pour l'ouvrir.",
  "Search by customer": "Rechercher par client",
  "Account manager": "Responsable du compte",
  "excl.": "HT",
  "incl.": "TTC",
  "Not saved yet. {{now}}, was {{was}}.": "Pas encore enregistré. {{now}}, au lieu de {{was}}.",
  "Save for {{month}} only": "Enregistrer pour {{month}} seulement",
  "Save from now on": "Enregistrer pour la suite",
  "Take out": "Retirer",
  "Put back": "Remettre",
  "Ask {{name}}": "Demander à {{name}}",
  "Ask in the discussion": "Demander dans la discussion",
  "Open the full editor": "Ouvrir l'éditeur complet",
  "Remove this added invoice": "Supprimer cette facture ajoutée",
  "Take out of {{month}}": "Retirer de {{month}}",
  "No invoice for {{month}}. It comes back by itself next month.":
    "Aucune facture pour {{month}}. Elle revient d'elle même le mois prochain.",
  "Last month billed": "Dernier mois facturé",
  "End the schedule": "Arrêter l'échéancier",
  "Ending the schedule stops these invoices only: a card link or a subscription elsewhere keeps running until it is turned off there.":
    "Arrêter l'échéancier arrête seulement ces factures : un lien de paiement par carte ou un abonnement ailleurs continue jusqu'à ce qu'il y soit désactivé.",
  Discussion: "Discussion",
  "Add an invoice someone forgot": "Ajouter une facture oubliée",
  "Address an agent found: {{address}}": "Adresse trouvée par un agent : {{address}}",
  "Use it": "L'utiliser",
  "Save the address": "Enregistrer l'adresse",
  "Billing address": "Adresse de facturation",
  "Schedules with no invoice in this run:": "Échéanciers sans facture dans ce lot :",
  "Or a customer with no schedule:": "Ou un client sans échéancier :",
  "Add to the run": "Ajouter au lot",
  "What it bills": "Ce qui est facturé",
  Quantity: "Quantité",
  "Unit price excl. VAT": "Prix unitaire HT",
  "This draft changed since you opened it, so nothing was saved. Open it again to see the change, then make yours.":
    "Ce brouillon a changé depuis que vous l'avez ouvert : rien n'a été enregistré. Rouvrez-le pour voir la modification, puis faites la vôtre.",
  "This draft comes from a schedule, so a change to its customer, lines or due date says whether it is for this month only or from now on. Change it from its row in the month-end run.":
    "Ce brouillon vient d'un échéancier : une modification de son client, de ses lignes ou de son échéance précise si elle vaut pour ce mois seulement ou désormais. Modifiez-le depuis sa ligne dans le lot de fin de mois.",
  "This invoice of the month-end run is being issued, so nothing was changed. Once it is issued, correct it with a credit note.":
    "Cette facture du lot de fin de mois est en cours d'émission : rien n'a été modifié. Une fois émise, corrigez-la par un avoir.",
  "This invoice is already issued, so nothing was changed. Correct it with a credit note.":
    "Cette facture est déjà émise : rien n'a été modifié. Corrigez-la par un avoir.",
}
