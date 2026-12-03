"""Monnaies : celle d'un pays, d'un magasin, d'une zone de recherche.

Chaque prix garde la monnaie dans laquelle il a été relevé, et l'app ne compare jamais deux
monnaies entre elles : une comparaison se fait dans la monnaie de la zone (celle du magasin le
plus proche dont on connaît le pays). Les magasins dont le pays est encore inconnu (importés
avant la version 0.11, tous en France) comptent en euros.
"""
from app.models import Store
from app.services.currency_data import COUNTRY_CURRENCY

DEFAULT_CURRENCY = "EUR"
CURRENCIES = frozenset(COUNTRY_CURRENCY.values())


def valid_country(code: str | None) -> str | None:
    """Code pays ISO 3166-1 alpha-2 reconnu (« fr » -> « FR »), sinon None."""
    code = (code or "").strip().upper()
    return code if code in COUNTRY_CURRENCY else None


def valid_currency(code: str | None) -> str | None:
    code = (code or "").strip().upper()
    return code if code in CURRENCIES else None


def for_country(country: str | None) -> str:
    return COUNTRY_CURRENCY.get((country or "").upper(), DEFAULT_CURRENCY)


def for_store(store: Store) -> str:
    return for_country(store.country)


def of_area(stores: list[tuple[Store, float | None]]) -> str:
    """Monnaie d'une zone : celle du plus proche magasin dont le pays est connu (liste triée par distance)."""
    for store, _ in stores:
        if store.country:
            return for_country(store.country)
    return DEFAULT_CURRENCY
