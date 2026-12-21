const KEY = "degvielas-cenas:preferences:v1";
export interface Preferences {
	discounts: Record<string, number>;
	networks: string[];
	stations: string[];
	favouritesOnly: boolean;
	targets: Record<string, number>;
	notify: boolean;
}

export function readPreferences(): Preferences {
	let data: Partial<Preferences> = {};
	try {
		data = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
	} catch { /* Storage is optional. */ }
	const strings = (list: unknown) => Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
	const numbers = (values: unknown) => Object.fromEntries(Object.entries(values ?? {})
		.filter(([,v]) => Number.isSafeInteger(v) && v > 0));
	return {
		discounts: numbers(data.discounts), networks: strings(data.networks), stations: strings(data.stations),
		targets: numbers(data.targets), favouritesOnly: data.favouritesOnly === true, notify: data.notify === true,
	};
}

export function savePreferences(data: Preferences): boolean {
	try {
		localStorage.setItem(KEY, JSON.stringify(data));
		return true;
	} catch { return false; }
}

export function toggleFavourite(list: string[], name: string) {
	return list.includes(name) ? list.filter(item => item !== name) : [...list, name];
}

export interface Offer {
	networkId: string;
	networkName: string;
	priceMilli: number;
}

export function effectivePrice(offer: Offer, product: string, preferences: Preferences): number {
	const discount = preferences.discounts[`${product}:${offer.networkId}`] ?? 0;
	return discount > 0 && discount < offer.priceMilli ? offer.priceMilli - discount : offer.priceMilli;
}

export function personalOffers(offers: Offer[], product: string, preferences: Preferences) {
	return offers.filter(o => !preferences.favouritesOnly || preferences.networks.includes(o.networkName))
		.map(o => ({...o, priceMilli: effectivePrice(o, product, preferences)}))
		.sort((a,b) => a.priceMilli - b.priceMilli);
}
