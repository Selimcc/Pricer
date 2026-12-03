"""Langue des messages de l'API : français ou anglais.

L'app envoie sa langue dans l'en-tête Accept-Language (« fr » ou « en ») ; sans en-tête, les
messages restent en français. Les phrases sont écrites en français dans le code et leur
traduction anglaise est ci-dessous : une phrase sans traduction reste en français (un test
vérifie qu'il n'en manque aucune).

    raise api_error(400, "too_far", "Tu es à {km} km de ce magasin…", km=number(2.4, 1))
"""
from contextvars import ContextVar

_language: ContextVar[str] = ContextVar("language", default="fr")


def language_from_header(header: str | None) -> str:
    """« en-US,en;q=0.9 » -> « en » ; « fr-FR » -> « fr ». Une autre langue : l'anglais."""
    first = (header or "").split(",")[0].split(";")[0].strip().lower()
    if not first or first.startswith("fr") or first == "*":
        return "fr"
    return "en"


def set_language(header: str | None) -> None:
    _language.set(language_from_header(header))


def language() -> str:
    return _language.get()


def tr(text: str, **params) -> str:
    """Phrase dans la langue de la requête, avec ses valeurs ({n}, {km}…)."""
    message = EN.get(text, text) if _language.get() == "en" else text
    return message.format(**params) if params else message


def number(value: float, decimals: int = 1) -> str:
    """2.4 -> « 2,4 » en français, « 2.4 » en anglais."""
    text = f"{value:.{decimals}f}"
    return text.replace(".", ",") if _language.get() == "fr" else text


def amount(value, currency: str) -> str:
    """« 4,19 € » en français, « €4.19 » en anglais ; « 4,19 CHF », « CHF 4.19 » pour une autre monnaie."""
    symbol = {"EUR": "€", "GBP": "£"}.get(currency, currency)
    text = number(float(value), 2)
    if _language.get() == "fr":
        return f"{text} {symbol}"
    return f"{symbol}{text}" if len(symbol) == 1 else f"{symbol} {text}"


EN: dict[str, str] = {
    # Accès, serveur
    "Clé d'accès manquante ou invalide (Moi → Serveur → Clé d'accès).":
        "Missing or invalid access key (Me → Server → Access key).",
    "La base de données ne répond pas. Réessaie dans quelques secondes.":
        "The database is not responding. Try again in a few seconds.",
    "Erreur inattendue du serveur. Réessaie dans un moment.": "Unexpected server error. Try again in a moment.",
    "Identifiant utilisateur invalide.": "Invalid user id.",
    # Produits
    "Ce code-barres n'est pas valide. La lecture a probablement échoué : rescanne le produit.":
        "This barcode is not valid. The scan probably failed: scan the product again.",
    "Produit inconnu de toutes nos sources. Tu peux l'ajouter toi-même.":
        "This product is unknown to all our sources. You can add it yourself.",
    "Produit inconnu. Scanne-le d'abord.": "Unknown product. Scan it first.",
    "Ce produit existe déjà.": "This product already exists.",
    "Ce produit a déjà une photo.": "This product already has a photo.",
    "{n} % sous le prix habituel": "{n}% below the usual price",
    # Photos
    "Photo trop lourde (max {mb} Mo).": "Photo too large (max {mb} MB).",
    "Ce fichier n'est pas une image lisible. Reprends la photo.": "This file is not a readable image. Take the photo again.",
    "Format d'image non pris en charge (JPEG, PNG ou WebP).": "Unsupported image format (JPEG, PNG or WebP).",
    "Les photos ne sont pas activées sur ce serveur.": "Photos are not enabled on this server.",
    "La photo n'a pas pu être enregistrée. Réessaie dans un moment.": "The photo could not be saved. Try again in a moment.",
    # Magasins, relevés, votes
    "Magasin introuvable.": "Store not found.",
    "Relevé introuvable.": "Price report not found.",
    "Ce relevé était déjà enregistré.": "This price report was already saved.",
    "L'heure du relevé est dans le futur : vérifie l'heure du téléphone.":
        "The report time is in the future: check your phone's clock.",
    "Relevé fait il y a plus de {days} jours : il n'est pas publié, le prix a pu changer depuis.":
        "Reported more than {days} days ago: it is not published, the price may have changed since.",
    "Beaucoup de relevés en peu de temps. Réessaie un peu plus tard.": "Many reports in a short time. Try again a bit later.",
    "Tu es à {km} km de ce magasin. Un relevé doit être fait sur place.":
        "You are {km} km from this store. A price must be reported on site.",
    "Le prix sans la promo doit être plus élevé que le prix affiché.":
        "The price without the offer must be higher than the displayed price.",
    "Merci ! Ton prix est en ligne.": "Thanks! Your price is online.",
    "Prix enregistré, mais il est très différent des autres relevés : il sera vérifié par la communauté.":
        "Price saved, but it is very different from other reports: the community will check it.",
    "Merci ! Ton bon plan anti-gaspi est visible autour de toi pendant {hours} h.":
        "Thanks! Your anti-waste deal is visible around you for {hours} h.",
    "Bon plan publié. Une photo de l'étiquette aide les autres à y croire.":
        "Deal published. A photo of the label helps others trust it.",
    "Prix enregistré. Ajoute une photo de l'étiquette pour qu'il soit plus fiable.":
        "Price saved. Add a photo of the label to make it more reliable.",
    "Seul l'auteur du relevé peut ajouter sa preuve.": "Only the author of the report can add its proof.",
    "Tu ne peux pas voter pour ton propre relevé.": "You cannot vote on your own report.",
    # Liste de courses
    "Ta liste est pleine (150 produits).": "Your list is full (150 products).",
    "Article introuvable.": "Item not found.",
    # Tickets de caisse
    "Beaucoup de tickets en peu de temps. Réessaie plus tard.": "Many receipts in a short time. Try again later.",
    "Impossible de lire cette image. Reprends la photo du ticket.": "This image cannot be read. Take the photo of the receipt again.",
    "La date d'achat ne peut pas être dans le futur.": "The purchase date cannot be in the future.",
    "Ticket introuvable.": "Receipt not found.",
    "La lecture des tickets n'est pas activée sur ce serveur.": "Receipt reading is not enabled on this server.",
    "Moteur de lecture absent (pytesseract).": "Text recognition engine missing (pytesseract).",
    "Tesseract n'est pas installé sur ce serveur.": "Tesseract is not installed on this server.",
    "Clé OCR.space manquante (OCR_SPACE_API_KEY).": "OCR.space key missing (OCR_SPACE_API_KEY).",
    "Le service de lecture des tickets ne répond pas. Réessaie dans un moment.":
        "The receipt reading service is not responding. Try again in a moment.",
    "Le ticket n'a pas pu être lu par le service de lecture. Réessaie dans un moment.":
        "The receipt could not be read by the reading service. Try again in a moment.",
    "Ligne introuvable.": "Line not found.",
    "Les lignes lues font {sum} sur un total de {total} : certaines lignes ont pu être mal lues.":
        "The lines read add up to {sum} out of a total of {total}: some lines may have been misread.",
    "Aucune ligne d'article n'a pu être lue. Reprends la photo bien à plat, avec plus de lumière.":
        "No item line could be read. Take the photo again, flat and with more light.",
    "Ce prix est déjà publié.": "This price is already published.",
    "Choisis d'abord le magasin du ticket.": "First choose the store of the receipt.",
    "{n} prix publié grâce à ton ticket. Merci !": "{n} price published from your receipt. Thanks!",
    "{n} prix publiés grâce à ton ticket. Merci !": "{n} prices published from your receipt. Thanks!",
    "Aucune ligne associée à un produit : rien à publier pour l'instant.":
        "No line is linked to a product: nothing to publish yet.",
    "{n} prix inhabituel sera vérifié par la communauté.": "{n} unusual price will be checked by the community.",
    "{n} prix inhabituels seront vérifiés par la communauté.": "{n} unusual prices will be checked by the community.",
    # Prix relevés sur les sites des enseignes (tâche des courses)
    "Prix {site}": "{site} price",
    "Prix en ligne": "Online price",
    "Aucune ligne (« lines ») dans l'envoi.": "No lines (\"lines\") in the payload.",
    "Trop de lignes : {n} pour {max} au maximum.": "Too many lines: {n} for {max} at most.",
    "« zone » doit contenir latitude et longitude.": "\"zone\" must contain latitude and longitude.",
    "enseigne ou prix invalide": "invalid retailer or price",
    "code-barres absent ou invalide": "missing or invalid barcode",
    "aucun magasin de l'enseigne à moins de {km} km": "no store of this chain within {km} km",
}
