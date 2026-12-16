// SPDX-License-Identifier: FSL-1.1-ALv2
//
// French copy for this app's UI, keyed by the English source text (see i18n.ts).
export const FR: Record<string, string> = {
  Local: "Local",
  "Product shipping profiles": "Fiches produit d'expédition",
  "No shipping profiles": "Aucune fiche d'expédition",
  "Profiles carry a product's unit weight so packs and quotes can be priced.":
    "Les fiches portent le poids unitaire d'un produit pour chiffrer les colis et les devis.",
  Profile: "Fiche",
  "Unit weight": "Poids unitaire",
  Variants: "Variantes",
  Status: "État",
  "Missing weight": "Poids manquant",
  Fix: "Corriger",
  Unused: "Inutilisée",
  "Short code not synced yet": "Code court pas encore synchronisé",
  "Short code conflicts with another profile": "Code court en conflit avec une autre fiche",
  Delete: "Supprimer",
  "Delete this profile?": "Supprimer cette fiche ?",
  Cancel: "Annuler",
  "Variants without a shipping profile": "Variantes sans fiche d'expédition",
  "Seen on {{count}} row(s)": "Vue sur {{count}} ligne(s)",
  "Link to existing profile": "Rattacher à une fiche existante",
  "Choose a profile": "Choisir une fiche",
  Link: "Rattacher",
  "Rows already resolved keep their parcels until the next sync.":
    "Les lignes déjà calculées gardent leurs colis jusqu'à la prochaine synchronisation.",
  "Could not save: {{message}}": "Enregistrement impossible : {{message}}",
  "This variant already uses another profile. Moving it changes {{fields}} and puts it in the chosen profile's packs.":
    "Cette variante utilise déjà une autre fiche. La déplacer change {{fields}} et la place dans les colis de la fiche choisie.",
  "This variant already uses another profile. Moving it puts it in the chosen profile's packs.":
    "Cette variante utilise déjà une autre fiche. La déplacer la place dans les colis de la fiche choisie.",
  "Move it": "La déplacer",
  "The order's address and the customer's verified address are not the same place":
    "L'adresse de la commande et l'adresse vérifiée du client ne désignent pas le même lieu",
  "Address differs": "Adresse différente",
  "Address differs: order's": "Adresse différente : celle de la commande",
  "Address differs: verified": "Adresse différente : l'adresse vérifiée",
  "Order address": "Adresse de la commande",
  "Verified address": "Adresse vérifiée",
  "Use order address": "Utiliser l'adresse de la commande",
  "Use verified address": "Utiliser l'adresse vérifiée",
  "A person picked the address below. It holds until either address changes.":
    "Une personne a choisi l'adresse ci-dessous. Ce choix tient tant qu'aucune des deux adresses ne change.",
  "The order's address and the customer's verified address differ. Pick the one this parcel goes to.":
    "L'adresse de la commande et l'adresse vérifiée du client diffèrent. Choisissez celle où part ce colis.",
  "Verified {{date}}": "Vérifiée le {{date}}",
  "Verified {{date}} by {{who}}": "Vérifiée le {{date}} par {{who}}",
  "Shipping the customer paid on the order": "Frais de port payés par le client sur la commande",
  "Paid {{amount}}": "Payé {{amount}}",
  "+ New pack": "+ Nouveau colis",
  "New pack": "Nouveau colis",
  Name: "Nom",
  "Gross weight (kg)": "Poids brut (kg)",
  "Length (cm)": "Longueur (cm)",
  "Width (cm)": "Largeur (cm)",
  "Height (cm)": "Hauteur (cm)",
  "Products in the pack": "Produits du colis",
  Product: "Produit",
  "Choose a product": "Choisir un produit",
  Quantity: "Quantité",
  "+ Add a product": "+ Ajouter un produit",
  "Create the pack": "Créer le colis",
  "Give the pack a name.": "Donnez un nom au colis.",
  "Weight and the three sizes are numbers above zero.":
    "Le poids et les trois dimensions sont des nombres supérieurs à zéro.",
  "Add at least one product to the pack.": "Ajoutez au moins un produit au colis.",
  // Offer list
  "via Boxtal": "via Boxtal",
  "DHL Express direct": "DHL Express en direct",
  "today, {{date}}": "aujourd'hui, {{date}}",
  "tomorrow, {{date}}": "demain, {{date}}",
  today: "aujourd'hui",
  "in 1 day": "en 1 jour",
  "in {{count}} days": "en {{count}} jours",
  direct: "en direct",
  "postal code": "code postal",
  city: "ville",
  country: "pays",
  street: "rue",
  "{{name}}: daily API quota reached": "{{name}} : quota quotidien d'API atteint",
  "{{name}}: refused the address ({{field}})": "{{name}} : adresse refusée ({{field}})",
  "{{name}}: refused the address": "{{name}} : adresse refusée",
  "{{name}}: no answer": "{{name}} : pas de réponse",
  "{{name}}: refused the connection's credentials": "{{name}} : identifiants de connexion refusés",
  "{{name}}: refused the account number": "{{name}} : numéro de compte refusé",
  "{{name}}: no price on your account for this shipment":
    "{{name}} : aucun tarif sur votre compte pour cet envoi",
  "{{name}}: no offer for this shipment": "{{name}} : aucune offre pour cet envoi",
  "{{name}}: could not price this shipment": "{{name}} : impossible de chiffrer cet envoi",
  "{{name}} is turned off for quotes: pick another offer":
    "{{name}} est désactivé pour les devis : choisissez une autre offre",
  "{{name}} is not connected: pick another offer":
    "{{name}} n'est pas connecté : choisissez une autre offre",
  Relay: "Relais",
  Home: "Domicile",
  Cheapest: "Le moins cher",
  Fastest: "Le plus rapide",
  "Sellers with no offer": "Vendeurs sans offre",
  "Offers for this shipment": "Offres pour cet envoi",
  "Carrier and offer: {{offer}}. Choose which offer to ship this order with.":
    "Transporteur et offre : {{offer}}. Choisissez l'offre pour expédier cette commande.",
  "Choose which offer to ship this order with": "Choisissez l'offre pour expédier cette commande",
  "Choose an offer": "Choisir une offre",
  "{{line}} (and {{count}} more)": "{{line}} (et {{count}} autres)",
  "Carrier offers": "Offres des transporteurs",
  "just now": "à l'instant",
  "{{count}} min ago": "il y a {{count}} min",
  "{{count}} h ago": "il y a {{count}} h",
  yesterday: "hier",
  "{{count}} days ago": "il y a {{count}} jours",
  "Needs attention: {{reason}}": "À vérifier : {{reason}}",
  "DHL refused the key": "DHL a refusé la clé",
  "Test environment: shipments are not tracked there":
    "Environnement de test : les envois n'y sont pas suivis",
  "Not checked yet: set the ship-from address; the first quote checks the key":
    "Pas encore vérifiée : renseignez l'adresse d'expédition ; le premier devis vérifie la clé",
  "Key checked when saved": "Clé vérifiée à l'enregistrement",
  "Key checked {{when}}": "Clé vérifiée {{when}}",
  "try again": "réessayez",
  "Could not save: {{reason}}": "Enregistrement impossible : {{reason}}",
  "The DHL Express details could not be read. Reload the page to try again.":
    "Les détails DHL Express n'ont pas pu être lus. Rechargez la page pour réessayer.",
  "DHL Express account": "Compte DHL Express",
  "DHL Express": "DHL Express",
  Test: "Test",
  Production: "Production",
  "Account ending {{digits}}": "Compte se terminant par {{digits}}",
  "Account number hidden": "Numéro de compte masqué",
  "{{used}} of {{total}} DHL API calls today":
    "{{used}} appels à l'API DHL sur {{total}} aujourd'hui",
  "DHL API calls today": "Appels à l'API DHL aujourd'hui",
  "DHL rates paused until {{time}} UTC: today's allowance is used":
    "Tarifs DHL en pause jusqu'à {{time}} UTC : le quota du jour est atteint",
  "Enabled for quotes": "Activé pour les devis",
  "Quotes compare DHL Express direct with Boxtal's offers":
    "Les devis comparent DHL Express en direct aux offres Boxtal",
  "Quotes come from Boxtal only; DHL shipments already bought stay tracked":
    "Les devis viennent de Boxtal seulement ; les envois DHL déjà achetés restent suivis",
  "1 DHL shipment is in transit: disconnecting pauses its tracking. Nothing is deleted.":
    "1 envoi DHL est en cours : la déconnexion met son suivi en pause. Rien n'est supprimé.",
  "{{count}} DHL shipments are in transit: disconnecting pauses their tracking. Nothing is deleted.":
    "{{count}} envois DHL sont en cours : la déconnexion met leur suivi en pause. Rien n'est supprimé.",
  "Saving…": "Enregistrement…",
  Save: "Enregistrer",
  Saved: "Enregistré",
  "{{country}} is where you ship from: DDP applies to the countries you ship to":
    "{{country}} est votre pays d'expédition : le DDP s'applique aux pays vers lesquels vous expédiez",
  "Duties and taxes": "Droits et taxes",
  "By default the recipient pays duties and taxes on delivery (DAP). Pick the countries where you pay them instead (DDP).":
    "Par défaut, le destinataire paie les droits et taxes à la livraison (DAP). Choisissez les pays où vous les payez à sa place (DDP).",
  "Paid by you (DDP) for:": "Payés par vous (DDP) pour :",
  "No country: the recipient pays everywhere (DAP)":
    "Aucun pays : le destinataire paie partout (DAP)",
  "Countries where you pay duties": "Pays où vous payez les droits",
  "Remove {{country}}": "Retirer {{country}}",
  "Add a country": "Ajouter un pays",
  "Add {{country}}": "Ajouter {{country}}",
  "DDP needs DHL to bill duties and taxes to your DHL account: ask your DHL account manager.":
    "Le DDP demande que DHL facture les droits et taxes sur votre compte DHL : voyez avec votre interlocuteur DHL.",
  "Enter an amount of 0 or more": "Saisissez un montant de 0 ou plus",
  "Enter the currency, a 3-letter code such as EUR":
    "Saisissez la devise, un code de 3 lettres comme EUR",
  Insurance: "Assurance",
  "Off by default. Each draft can still change it for its own shipment.":
    "Désactivée par défaut. Chaque brouillon peut la modifier pour son propre envoi.",
  Off: "Désactivée",
  "Insure shipments worth at least": "Assurer les envois d'une valeur d'au moins",
  Amount: "Montant",
  Currency: "Devise",
  "Enter a closing time from 00:00 to 23:59":
    "Saisissez une heure de fermeture entre 00:00 et 23:59",
  "The pickup place is at most {{max}} characters":
    "Le lieu d'enlèvement fait au plus {{max}} caractères",
  Pickup: "Enlèvement",
  "By default a DHL pickup is booked with the first label of the day.":
    "Par défaut, un enlèvement DHL est réservé avec la première étiquette du jour.",
  "Book a DHL pickup with the first label of the day":
    "Réserver un enlèvement DHL avec la première étiquette du jour",
  "We have a regular daily DHL pickup": "Nous avons un enlèvement DHL quotidien régulier",
  "Closing time (HH:MM)": "Heure de fermeture (HH:MM)",
  "Where the driver collects (optional)": "Où le chauffeur récupère les colis (facultatif)",
  "e.g. Reception, building B": "par ex. Accueil, bâtiment B",
  "Each SDT number needs its 2-letter country code":
    "Chaque numéro SDT a besoin de son code pays à 2 lettres",
  "Customs identity": "Identité douanière",
  "Printed on the customs documents of your exports.":
    "Imprimée sur les documents douaniers de vos exportations.",
  "Shipper EORI number": "Numéro EORI de l'expéditeur",
  "Suggested from your invoicing profile: {{eori}}":
    "Suggéré d'après votre profil de facturation : {{eori}}",
  "Use it": "L'utiliser",
  "Saved only when you press Save": "Enregistré seulement quand vous appuyez sur Enregistrer",
  "Simplified duty and tax numbers (SDT), per destination country":
    "Numéros de droits et taxes simplifiés (SDT), par pays de destination",
  "Country code": "Code pays",
  "SDT number": "Numéro SDT",
  "Remove this number": "Retirer ce numéro",
  "Add an SDT number": "Ajouter un numéro SDT",
  Returns: "Retours",
  "Off by default: DHL return labels need Import Express on your DHL account.":
    "Désactivé par défaut : les étiquettes retour DHL demandent Import Express sur votre compte DHL.",
  "Import Express is enabled on our DHL account": "Import Express est activé sur notre compte DHL",
  "Return labels can be bought from DHL Express":
    "Les étiquettes retour peuvent être achetées chez DHL Express",
  "Return labels are bought from Boxtal only":
    "Les étiquettes retour sont achetées chez Boxtal seulement",
  "Carriers in quotes": "Transporteurs dans les devis",
  "Show DHL Express offers sold by Boxtal": "Afficher les offres DHL Express vendues par Boxtal",
  "Quotes list DHL Express offers sold by Boxtal beside DHL Express direct":
    "Les devis listent les offres DHL Express vendues par Boxtal à côté de DHL Express en direct",
  "Quotes list DHL Express direct only": "Les devis listent DHL Express en direct seulement",
  "Changing this needs the permission to edit shipping settings.":
    "Pour modifier ce réglage, il faut la permission de modifier les réglages d'expédition.",
  "DHL Express options": "Options DHL Express",
  "(AWB)": "(LTA)",
  "Asking DHL…": "Demande à DHL…",
  "Claim recorded in Liaison.": "Réclamation enregistrée dans Liaison.",
  "File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting waybill {{awb}}. Keep the packaging and photos of the damage.":
    "Déposez cette réclamation auprès du service client DHL Express (MyDHL+ ou votre contact DHL), en citant la lettre de transport {{awb}}. Gardez l'emballage et des photos des dégâts.",
  "File this claim with DHL Express customer service (MyDHL+ or your DHL contact), quoting the shipment's waybill. Keep the packaging and photos of the damage.":
    "Déposez cette réclamation auprès du service client DHL Express (MyDHL+ ou votre contact DHL), en citant la lettre de transport de l'envoi. Gardez l'emballage et des photos des dégâts.",
  "Claim sent for approval. Once approved it is recorded in Liaison, and you file it with DHL Express.":
    "Réclamation envoyée pour approbation. Une fois approuvée, elle est enregistrée dans Liaison et vous la déposez auprès de DHL Express.",
  Copied: "Copié",
  Copy: "Copier",
  Customs: "Douane",
  "Customs invoice (ours)": "Facture douanière (la nôtre)",
  "DHL connection missing: tracking paused": "Connexion DHL absente : suivi en pause",
  "DHL did not answer.": "DHL n'a pas répondu.",
  "DHL did not take the invoice electronically on this lane":
    "DHL n'a pas accepté la facture par voie électronique sur cette liaison",
  "DHL has no cancel: the label is voided in Liaison and you destroy the printed copy. DHL bills per your contract for labels that were not used. A person approves the void first.":
    "DHL n'a pas d'annulation : l'étiquette est annulée dans Liaison et vous détruisez l'exemplaire imprimé. DHL facture selon votre contrat les étiquettes non utilisées. Une personne approuve d'abord l'annulation.",
  "DHL has no waybill for this shipment yet.":
    "DHL n'a pas encore de lettre de transport pour cet envoi.",
  "DHL returned no label: void and re-create":
    "DHL n'a renvoyé aucune étiquette : annulez et recréez l'envoi",
  "DHL warnings": "Avertissements DHL",
  "Not retrievable from DHL: print it from MyDHL+":
    "DHL ne la fournit plus : imprimez-la depuis MyDHL+",
  "Daily pickup": "Enlèvement quotidien",
  Damaged: "Endommagé",
  Documents: "Documents",
  "Duties billed to your DHL account": "Droits facturés sur votre compte DHL",
  "Enter the amount to claim.": "Saisissez le montant réclamé.",
  "In the print pack": "Dans le lot d'impression",
  Incoterm: "Incoterm",
  "Insured for {{amount}}": "Assuré pour {{amount}}",
  Label: "Étiquette",
  "Last checked {{last}}": "Dernière vérification {{last}}",
  "Last checked {{last}}, next check about {{next}}":
    "Dernière vérification {{last}}, prochaine vers {{next}}",
  Late: "En retard",
  Lost: "Perdu",
  "No DHL scan yet": "Aucun scan DHL pour l'instant",
  "Not insured": "Non assuré",
  "Not received from DHL": "Non reçue de DHL",
  Open: "Ouvrir",
  "Open ({{copies}} copies)": "Ouvrir ({{copies}} exemplaires)",
  "Open claim": "Ouvrir une réclamation",
  "Paper copies required: {{count}} in the print pack":
    "Copies papier requises : {{count}} dans le lot d'impression",
  "Paperless Trade is not used on this shipment":
    "Paperless Trade n'est pas utilisé pour cet envoi",
  "Pickup booked for {{date}}": "Enlèvement réservé pour le {{date}}",
  "Pickup booked for {{date}} (ref {{dcn}})": "Enlèvement réservé pour le {{date}} (réf. {{dcn}})",
  "Pickup booking failed: book it in MyDHL+":
    "La réservation de l'enlèvement a échoué : réservez-le dans MyDHL+",
  "Pickup cancelled": "Enlèvement annulé",
  Piece: "Colis",
  Pieces: "Colis",
  "Print pack": "Lot d'impression",
  "Re-fetch waybill": "Récupérer la lettre de transport",
  "Reading the shipment…": "Lecture de l'envoi…",
  "Send for approval": "Envoyer pour approbation",
  "Sent electronically (Paperless Trade)": "Envoyée par voie électronique (Paperless Trade)",
  "Sent for approval. The label is voided in Liaison once it is approved.":
    "Envoyé pour approbation. L'étiquette est annulée dans Liaison une fois approuvée.",
  "Size (cm)": "Dimensions (cm)",
  "The claim was refused.": "La réclamation a été refusée.",
  "The file could not be opened.": "Le fichier n'a pas pu être ouvert.",
  "The label could not be opened.": "L'étiquette n'a pas pu être ouverte.",
  "The print pack could not be opened.": "Le lot d'impression n'a pas pu être ouvert.",
  "The shipment could not be read. Try again in a minute.":
    "L'envoi n'a pas pu être lu. Réessayez dans une minute.",
  "The void was refused.": "L'annulation a été refusée.",
  "Track on dhl.com": "Suivre sur dhl.com",
  Tracking: "Suivi",
  "Tracking paused until 00:00 UTC (daily DHL allowance used)":
    "Suivi en pause jusqu'à 00:00 UTC (quota DHL du jour atteint)",
  Update: "Mise à jour",
  "Void label": "Annuler l'étiquette",
  "Void this DHL label?": "Annuler cette étiquette DHL ?",
  "Voided in Liaison.": "Annulée dans Liaison.",
  "Voided in Liaison. Destroy the printed label. DHL bills per your contract for labels that were not used.":
    "Annulée dans Liaison. Détruisez l'étiquette imprimée. DHL facture selon votre contrat les étiquettes non utilisées.",
  Waybill: "Lettre de transport",
  "Waybill {{awb}}": "Lettre de transport {{awb}}",
  "already in Liaison, bought through Boxtal: Boxtal follows its tracking":
    "déjà dans Liaison, acheté via Boxtal : Boxtal en assure le suivi",
  "DHL Express does not know this waybill number.":
    "DHL Express ne connaît pas ce numéro de lettre de transport.",
  "label not retrievable from DHL: print it from MyDHL+":
    "étiquette non récupérable auprès de DHL : imprimez-la depuis MyDHL+",
  Weight: "Poids",
  "What happened": "Ce qui s'est passé",
  "Boxtal order ids": "Identifiants de commande Boxtal",
  Seller: "Vendeur",
  Import: "Importer",
  "Importing…": "Import en cours…",
  "Imported {{imported}}, updated {{updated}}, failed {{failed}}.":
    "{{imported}} importé(s), {{updated}} mis à jour, {{failed}} en échec.",
  "Import failed: {{reason}}": "Échec de l'import : {{reason}}",
  "DHL Express waybill numbers": "Numéros de lettre de transport DHL Express",
  "Paste Boxtal order ids (comma or newline separated). Only orders created through this API application are fetchable. Boxtal has no API to list web-interface orders.":
    "Collez des identifiants de commande Boxtal (séparés par des virgules ou des retours à la ligne). Seules les commandes créées par cette application API peuvent être récupérées. Boxtal n'a pas d'API pour lister les commandes de l'interface web.",
  "Paste DHL Express waybill numbers (comma or newline separated). Liaison imports the tracking and the waybill copy. DHL does not serve the label again: print it from MyDHL+.":
    "Collez des numéros de lettre de transport DHL Express (séparés par des virgules ou des retours à la ligne). Liaison importe le suivi et la copie de la lettre de transport. DHL ne fournit plus l'étiquette : imprimez-la depuis MyDHL+.",
  "{{when}} local time": "{{when}} heure locale",
  "An admin manages the DHL Express options.": "Un administrateur gère les options DHL Express.",
}
