"""Importing this package registers every fuel source. `cli.py` imports it
for the side effect; individual parser modules stay import-free of the
registry so they're testable in isolation (see tests/test_sources_*.py).
"""

from collector.core.registry import register
from collector.core.runner import FuelSource
from collector.sources.fuel import circlek, straujupite, viada, virsi

register(
    FuelSource(
        source_id=circlek.SOURCE_ID,
        network_id=circlek.NETWORK_ID,
        url="https://www.circlek.lv/degviela-miles/degvielas-cenas",
        parser=circlek.parse,
        parser_version="circlek@1",
    )
)

register(
    FuelSource(
        source_id=straujupite.SOURCE_ID,
        network_id=straujupite.NETWORK_ID,
        url="https://straujupite.lv/degvielas-cenas/",
        parser=straujupite.parse,
        parser_version="straujupite@1",
    )
)

register(
    FuelSource(
        source_id=virsi.SOURCE_ID,
        network_id=virsi.NETWORK_ID,
        url="https://www.virsi.lv/lv/privatpersonam/degviela/degvielas-un-elektrouzlades-cenas",
        parser=virsi.parse,
        parser_version="virsi@1",
    )
)

register(
    FuelSource(
        source_id=viada.SOURCE_ID,
        network_id=viada.NETWORK_ID,
        url="https://www.viada.lv/zemakas-degvielas-cenas/",
        parser=viada.parse,
        parser_version="viada@2",
    )
)

# kool-fuel-web is not registered: since 2026-12-16 www.kool.lv/degviela/
# answers 404 and the KOOL site no longer shows fuel prices anywhere, so its
# source row says unpublished (db/migrations/0013_kool_unpublished.sql).
# kool.py and its tests stay, in case KOOL starts publishing them again.
