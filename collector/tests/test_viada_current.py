from collector.sources.fuel.viada import parse


def test_label_table_preserves_stations_and_distinct_grades():
    html = "<span>Cenas spēkā no 21.12.2026.</span>" + "".join(
        f"""<div class="fuel-table__row">
        <div class="fuel-table__fuel"><span>{label}</span></div>
        <p class="fuel-table__price">{price} <span>EUR / L</span></p>
        <ul class="fuel-table__stations"><li><a class="fuel-table__station">ADUS Ulmaņa</a>
        <span class="fuel-table__address">Kārļa Ulmaņa gatve 67, Rīga</span></li></ul></div>"""
        for label, price in [
            ("95 Multi FX", "1.547"),
            ("95 Multi FX plus", "1.572"),
            ("D", "1.794"),
        ]
    )
    prices = parse(html)
    assert [(p.product, p.price_milli) for p in prices] == [("P95", 1547), ("DSL", 1794)]
    assert prices[0].where_text == "ADUS Ulmaņa: Kārļa Ulmaņa gatve 67, Rīga"
    assert prices[0].valid_from == "2026-12-21"
