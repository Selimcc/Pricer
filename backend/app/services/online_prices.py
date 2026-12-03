"""Prix relevés sur les sites des enseignes par la tâche « panier de la semaine » de Selim.

Chaque semaine, cette tâche compare ses produits sur les sites des enseignes pour remplir son panier
(navigateur de l'app Claude, à rythme humain, avec son compte) et envoie ici les prix relevés
(POST /imports/basket). Pricer ne lit aucun site lui-même.

Ces prix gardent la source « online » et le nom du site (« Prix carrefour.fr ») : ce sont les prix
du site de l'enseigne, pas des prix relevés en rayon. SHOW_ONLINE_PRICES=false les masque,
`python -m app.jobs.purge --online` les supprime.
"""
import re
from dataclasses import dataclass

from app.core.i18n import tr


@dataclass(frozen=True)
class Retailer:
    key: str
    site: str
    # Noms d'enseigne OpenStreetMap auxquels le prix du site s'applique
    chain_re: re.Pattern
    # Mêmes prix dans tous les magasins : le prix du site vaut pour chacun. Sinon, il ne va
    # qu'au magasin de l'enseigne le plus proche (ou à celui de la ville indiquée).
    national: bool = False

    @property
    def label(self) -> str:
        return tr("Prix {site}", site=self.site)

    def applies_to(self, chain: str | None) -> bool:
        return bool(chain) and self.chain_re.search(chain.strip()) is not None


RETAILERS: dict[str, Retailer] = {r.key: r for r in [
    Retailer("intermarche", "intermarche.com", re.compile(r"^intermarch", re.I)),
    # Hyper et Market ; les formats de proximité (City, Express…) ont leurs propres prix
    Retailer("carrefour", "carrefour.fr",
             re.compile(r"^carrefour(?!\s*(city|express|contact|montagne|bio|drive))", re.I)),
    Retailer("auchan", "auchan.fr", re.compile(r"^auchan", re.I)),
    Retailer("leclerc", "e.leclerc", re.compile(r"leclerc", re.I)),
    Retailer("monoprix", "monoprix.fr", re.compile(r"^monoprix", re.I)),
    Retailer("franprix", "franprix.fr", re.compile(r"^franprix", re.I)),
    Retailer("lidl", "lidl.fr", re.compile(r"^lidl", re.I)),
    # Prix nationaux, les mêmes dans tous les magasins
    Retailer("picard", "picard.fr", re.compile(r"^picard", re.I), national=True),
]}


def user_id_for(retailer: Retailer) -> str:
    return f"online:{retailer.key}"


def label_for(user_id: str | None) -> str:
    """« online:carrefour » -> « Prix carrefour.fr »."""
    key = (user_id or "").split(":", 1)[-1]
    return RETAILERS[key].label if key in RETAILERS else tr("Prix en ligne")
