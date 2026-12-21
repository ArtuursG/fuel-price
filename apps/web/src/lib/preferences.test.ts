import { expect, it } from "vitest";
import { personalOffers, readPreferences, toggleFavourite } from "./preferences";
import { compareWeeks } from "./borders";
import { roadTrips } from "./detour";

it("applies only the selected product discount and then ranks the selected networks", () => {
	const offers = [
		{networkId:"a",networkName:"A",priceMilli:1560},
		{networkId:"b",networkName:"B",priceMilli:1600},
	];
	const preferences = readPreferences();
	preferences.discounts["P95:b"] = 51;
	expect(personalOffers(offers,"P95",preferences)[0].priceMilli).toBe(1549);
	expect(personalOffers(offers,"DSL",preferences)[0].priceMilli).toBe(1560);
	preferences.favouritesOnly = true;
	preferences.networks = toggleFavourite([], "A");
	expect(personalOffers(offers,"P95",preferences)).toEqual([offers[0]]);
	expect(toggleFavourite(preferences.networks, "A")).toEqual([]);
});

it("uses the exact prior weeks without shifting missing data", () => {
	const row = {merchant:"LT",product:"P95",avg_price_milli:1550};
	const comparison = compareWeeks([{...row,week_monday:"2026-12-14"},
		{...row,week_monday:"2026-11-30"},{...row,week_monday:"2026-11-16",avg_price_milli:1570}]);
	expect(comparison.rows[0].weekAgo.LT).toBeUndefined();
	expect(comparison.rows[0].monthAgo.LT).toBe(1570);
});

it("adds both directions, rejects a missing leg or a far-away snapped point", () => {
	const data = {code:"Ok",sources:[{distance:2},{distance:3}],distances:[[0,2200],[3100,0]]};
	expect(roadTrips(data,1)).toEqual([5.3]);
	expect(() => roadTrips({...data, distances:[[0,2200],[null,0]]},1)).toThrow();
	expect(() => roadTrips({...data, sources:[{distance:2},{distance:501}]},1)).toThrow();
});
