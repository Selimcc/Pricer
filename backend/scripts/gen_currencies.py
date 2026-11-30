"""Génère app/services/currency_data.py depuis les données CLDR (Babel) : monnaie de chaque pays.

Outil de développement seulement (pip install babel) ; l'API n'utilise que le fichier généré.
"""
import sys
from datetime import date
from pathlib import Path

import babel
from babel.core import get_global
from babel.numbers import get_territory_currencies

today = date(2026, 11, 30)
# Changements plus récents que les données CLDR de Babel
OVERRIDES = {"BG": "EUR"}  # Bulgarie : euro depuis le 1er janvier 2026
mapping = {}
for territory in sorted(get_global("territory_currencies")):
    if len(territory) != 2 or not territory.isalpha() or territory in ("ZZ", "EU", "UN", "QO", "XA", "XB", "EZ"):
        continue
    current = get_territory_currencies(territory, start_date=today, tender=True)
    if current:
        mapping[territory] = current[0]
mapping.update(OVERRIDES)

out = Path(sys.argv[1])
lines = [
    '"""Monnaie ayant cours dans chaque pays (code ISO 3166-1 -> code ISO 4217).',
    "",
    f"Généré depuis les données CLDR (Babel {babel.__version__}) au {today.strftime('%d/%m/%Y')} :",
    "python scripts/gen_currencies.py app/services/currency_data.py (corrections récentes dans OVERRIDES).",
    '"""',
    "",
    "COUNTRY_CURRENCY = {",
]
items = list(mapping.items())
for i in range(0, len(items), 6):
    chunk = ", ".join(f'"{k}": "{v}"' for k, v in items[i:i + 6])
    lines.append(f"    {chunk},")
lines.append("}")
lines.append("")
out.write_text("\n".join(lines))
print(len(mapping), "pays ;", {k: mapping.get(k) for k in ("FR", "CH", "GB", "US", "BR", "BG", "HR", "MC", "AD", "ME", "XK", "PF", "NC", "RE", "TN", "MA", "JP", "CA")})
