"""Parser for viada-fuel-web (docs/sources.yaml). Pure function: HTML in,
FuelPrice records out.

Current markup uses visible labels. Keep the legacy image table for older snapshots.
95 Multi FX plus is a separate grade and must never overwrite regular P95.
"""

from __future__ import annotations

import logging
import re

from bs4 import BeautifulSoup

from collector.core.models import FuelPrice

logger = logging.getLogger(__name__)

SOURCE_ID = "viada-fuel-web"
NETWORK_ID = "viada"

PRODUCT_MAP = {
    "petrol_95ecto_new.png": "P95",
    "petrol_98_new.png": "P98",
    "petrol_d_new.png": "DSL",
    "petrol_d_ecto_new.png": "DSL_PLUS",
    "GAZE.png": "LPG",
    "petrol_e85_new.png": "E85",
}

_PRICE_RE = re.compile(r"([\d.]+)\s*EUR")
_VALID_FROM_RE = re.compile(r"Cenas sp[ēe]k[āa] no (\d{2})\.(\d{2})\.(\d{4})")


def _clean_text(text: str) -> str:
    return " ".join(text.replace("\xa0", " ").split())


def _parse_price_milli(text: str) -> int:
    match = _PRICE_RE.search(text)
    if not match:
        raise ValueError(f"Could not parse price from: {text!r}")
    return round(float(match.group(1)) * 1000)


def extract_valid_from(soup: BeautifulSoup) -> str | None:
    for p in soup.find_all(["p", "span"]):
        match = _VALID_FROM_RE.search(p.get_text())
        if match:
            day, month, year = match.groups()
            return f"{year}-{month}-{day}"
    return None


def parse(html: str) -> list[FuelPrice]:
    soup = BeautifulSoup(html, "html.parser")
    valid_from = extract_valid_from(soup)
    prices: list[FuelPrice] = []

    rows = soup.select(".fuel-table__row")
    labels = {
        "95 Multi FX": "P95",
        "98 Multi FX": "P98",
        "D": "DSL",
        "D Multi FX": "DSL_PLUS",
        "Gāze": "LPG",
        "E85": "E85",
    }
    for row in rows:
        label = row.select_one(".fuel-table__fuel span")
        amount = row.select_one(".fuel-table__price")
        if not label or not amount:
            continue
        product = labels.get(_clean_text(label.get_text(" ")))
        if not product:
            continue
        places = []
        for station in row.select(".fuel-table__stations li"):
            address = station.select_one(".fuel-table__address")
            name = station.select_one(".fuel-table__station")
            if address:
                prefix = _clean_text(name.get_text(" ")) if name else "DUS"
                places.append(f"{prefix}: {_clean_text(address.get_text(' '))}")
        prices.append(
            FuelPrice(
                network_id=NETWORK_ID,
                scope="cheapest",
                product=product,
                price_milli=_parse_price_milli(_clean_text(amount.get_text(" "))),
                where_text=", ".join(places) or None,
                valid_from=valid_from,
            )
        )
    if rows:
        return prices

    for row in soup.find_all("tr"):
        cells = row.find_all("td")
        if len(cells) < 3:
            continue
        img = cells[0].find("img")
        if img is None or not img.get("src"):
            continue

        filename = img["src"].rsplit("/", 1)[-1]
        product = PRODUCT_MAP.get(filename)
        if product is None:
            logger.warning("Unknown Viada product image: %s", filename)
            continue

        price_text = _clean_text(cells[1].get_text(" "))
        where_text = _clean_text(cells[2].get_text(" "))

        prices.append(
            FuelPrice(
                network_id=NETWORK_ID,
                scope="cheapest",
                product=product,
                price_milli=_parse_price_milli(price_text),
                where_text=where_text or None,
                valid_from=valid_from,
            )
        )

    return prices
