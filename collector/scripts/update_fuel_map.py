"""Refresh the separate ODbL fuel-station location dataset; never imports prices.

Run from the repository root with: uv run --project collector python
collector/scripts/update_fuel_map.py. The previous file survives any fetch error.
"""

import argparse
import json
import math
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

QUERY = (
    '[out:json][timeout:60];area["ISO3166-1"="LV"]["admin_level"="2"]->.lv;'
    'nwr["amenity"="fuel"](area.lv);out center tags;'
)
URL = "https://overpass-api.de/api/interpreter"
PRODUCT_TAGS = {
    "octane_95": "P95",
    "octane_98": "P98",
    "diesel": "DSL",
    "lpg": "LPG",
    "cng": "CNG",
    "e85": "E85",
}


def normalize(data):
    stations = []
    for item in data.get("elements", []):
        tags = item.get("tags", {})
        if tags.get("amenity") != "fuel" or tags.get("access") in {"private", "no"}:
            continue
        if tags.get("disused") == "yes" or tags.get("abandoned") == "yes":
            continue
        center = item.get("center", item)
        lat, lon = center.get("lat"), center.get("lon")
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (lat, lon)):
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        osm_id = f"{item['type']}/{item['id']}"
        network = tags.get("brand") or tags.get("operator") or "Cits tīkls"
        address = " ".join(filter(None, [tags.get("addr:street"), tags.get("addr:housenumber")]))
        stations.append(
            {
                "id": f"osm:{osm_id}",
                "kind": "fuel",
                "network": network,
                "name": tags.get("name") or network or "Degvielas uzpildes stacija",
                "address": ", ".join(
                    filter(None, [address, tags.get("addr:city") or tags.get("addr:place") or ""])
                ),
                "lat": lat,
                "lon": lon,
                "products": [
                    code for tag, code in PRODUCT_TAGS.items() if tags.get(f"fuel:{tag}") == "yes"
                ],
                "sourceUrl": f"https://www.openstreetmap.org/{osm_id}",
            }
        )
    return stations


def from_extract(path):
    """Read an OSM country extract when Overpass is unavailable."""
    import osmium

    tags = osmium.filter.TagFilter(("amenity", "fuel"))
    reader = osmium.FileProcessor(str(path)).with_locations().with_filter(tags)
    elements = []
    for item in reader:
        if item.is_node():
            lat, lon = item.location.lat, item.location.lon
        elif item.is_way() and item.nodes:
            points = [(n.lat, n.lon) for n in item.nodes]
            lat, lon = (round((min(axis) + max(axis)) / 2, 7) for axis in zip(*points, strict=True))
        else:
            continue
        elements.append(
            {
                "type": "node" if item.is_node() else "way",
                "id": item.id,
                "lat": lat,
                "lon": lon,
                "tags": dict(item.tags),
            }
        )
    timestamp = reader.header.get("osmosis_replication_timestamp")
    return {"elements": elements, "osm3s": {"timestamp_osm_base": timestamp}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", type=Path, help="Local Geofabrik Latvia .osm.pbf file")
    args = parser.parse_args()
    source = URL
    if args.pbf:
        source = "https://download.geofabrik.de/europe/latvia.html"
        data = from_extract(args.pbf)
    else:
        request = Request(
            URL + "?" + urlencode({"data": QUERY}),
            headers={"User-Agent": "fuel-price/0.1 (+https://github.com/ArtuursG/fuel-price)"},
        )
        with urlopen(request, timeout=85) as response:
            data = json.load(response)
    if data.get("remark"):
        raise RuntimeError(f"Overpass returned an incomplete result: {data['remark']}")
    stations = normalize(data)
    if not stations:
        raise RuntimeError("No fuel stations returned; preserving the previous dataset")
    payload = {
        "attribution": "© OpenStreetMap contributors",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "source": source,
        "fetchedAt": datetime.now(UTC).isoformat(),
        "dataAsOf": data.get("osm3s", {}).get("timestamp_osm_base"),
        "stations": sorted(stations, key=lambda station: station["id"]),
    }
    target = Path(__file__).resolve().parents[2] / "apps/web/public/data/fuel-stations.json"
    if target.exists():
        previous = json.loads(target.read_text(encoding="utf-8"))
        if len(stations) < 0.9 * len(previous["stations"]):
            raise RuntimeError("Station count dropped by more than 10%, keeping previous file")
        if (previous.get("dataAsOf") or "") > (payload["dataAsOf"] or ""):
            raise RuntimeError("Stale Overpass snapshot, keeping previous file")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    temporary.replace(target)
    print(f"Saved {len(stations)} fuel station locations to {target}")


if __name__ == "__main__":
    main()
