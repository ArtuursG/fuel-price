import { fetchRoadTrips, haversineKm, roadDistanceEstimateKm, type CityOrigin, type StationLocation } from "../lib/detour";
import { formatMoney, formatPrice } from "../lib/prices";
import { effectivePrice, readPreferences, savePreferences, toggleFavourite, type Offer } from "../lib/preferences";
import { routeUrl } from "../lib/station-map";
import { rememberFields } from "./remember-fields";

interface Quote extends StationLocation, Offer {
	id: string;
	address: string;
	product: string;
}

export function startNearby() {
	const el = <T,>(id: string) => document.getElementById(id) as unknown as T;
	const {cities, quotes}: {cities: CityOrigin[]; quotes: Quote[]} = JSON.parse(el<HTMLElement>("detour-data").textContent!);
	const fuel = el<HTMLSelectElement>("detour-product");
	const city = el<HTMLSelectElement>("detour-city");
	const litres = el<HTMLInputElement>("detour-liters");
	const consumption = el<HTMLInputElement>("detour-consumption");
	const radius = el<HTMLSelectElement>("detour-radius");
	const filter = el<HTMLSelectElement>("detour-only");
	const locate = el<HTMLButtonElement>("detour-locate");
	const route = el<HTMLButtonElement>("detour-route");
	const message = el<HTMLElement>("detour-status");
	const result = el<HTMLElement>("detour-result");
	const km = (value: number) => value.toLocaleString("lv-LV", {minimumFractionDigits:1, maximumFractionDigits:1});
	const prefs = readPreferences();
	rememberFields();
	let origin: StationLocation | undefined;
	let distances = new Map<string, number>();
	let candidates: Quote[] = [];
	let revision = 0;
	let pending = false;
	function resetRoutes() {
		revision++;
		distances.clear();
		message.textContent = "";
		render();
	}
	function render() {
		result.replaceChildren();
		route.disabled = true;
		if (!origin) return;
		const point = origin;
		const available = quotes.filter(q => q.product === fuel.value &&
			(filter.value !== "network" || prefs.networks.includes(q.networkName)) &&
			(filter.value !== "station" || prefs.stations.includes(q.id)))
			.map(q => ({...q, km: haversineKm(point, q), net:effectivePrice(q, q.product, prefs)}))
			.filter(q => q.km <= Number(radius.value));
		candidates = available;
		if (!available.length) {
			result.textContent = "Šajā atlasē nav staciju ar apstiprinātu cenu. Palielini rādiusu vai maini atlasi.";
			return;
		}
		if (!(litres.valueAsNumber > 0 && consumption.valueAsNumber > 0)) {
			result.textContent = "Norādi uzpildes apjomu un patēriņu.";
			return;
		}
		const measured = available.every(q => distances.has(q.id));
		route.disabled = measured || pending || candidates.length > 20;
		const rows = available.map(q => {
			const round = measured ? distances.get(q.id)! : 2 * roadDistanceEstimateKm(q.km);
			const drive = round * consumption.valueAsNumber / 100 * q.net;
			return {...q, round, drive, total: litres.valueAsNumber * q.net + drive};
		}).sort((a,b) => a.total - b.total);
		const nearest = rows.reduce((a,b) => a.round <= b.round ? a : b);
		const cheapest = Math.min(...rows.map(q => q.net));
		const best = rows[0];
		const heading = document.createElement("h2");
		heading.textContent = rows.length === 1 ? "Viena zināma cena" :
			nearest.total - best.total < 5 ? "Tuvākā stacija ir tikpat izdevīga vai lētāka" :
			`Ietaupījums pret tuvāko staciju · ${formatMoney(nearest.total - best.total)} €`;
		const note = document.createElement("p");
		note.textContent = (measured ? "Ceļa attālums pēc OSRM maršruta." : "Aptuvens ceļš turp un atpakaļ, taisnes attālumu reizinot ar 1,3 katrā virzienā.") +
			" Sakārtots pēc uzpildes un brauciena kopējām izmaksām." +
			(candidates.length > 20 ? " Ceļa maršrutiem sašaurini atlasi līdz 20 stacijām." : "");
		result.appendChild(heading);
		result.appendChild(note);
		for (const station of rows) {
			const item = document.createElement("article");
			const name = document.createElement("strong");
			name.textContent = `${station.networkName} · ${station.address}`;
			const value = document.createElement("b");
			value.textContent = `${formatMoney(station.total)} €`;
			const info = document.createElement("span");
			info.textContent = [station === nearest ? "Tuvākā" : "", station.net === cheapest ? "Zemākā cena" : "",
				`${formatPrice(station.net)} €/l`, `${km(station.round)} km abos virzienos`, `ceļš ${formatMoney(station.drive)} €`].filter(Boolean).join(" · ");
			const star = document.createElement("button");
			star.className = "button";
			star.textContent = prefs.stations.includes(station.id) ? "★ Izlasē" : "☆ Izlasei";
			star.onclick = () => {
				prefs.stations = toggleFavourite(prefs.stations, station.id);
				if (!savePreferences(prefs)) message.textContent = "Pārlūks neļauj saglabāt izlasi.";
				render();
			};
			const go = document.createElement("a");
			go.href = routeUrl(station);
			go.textContent = "Atvērt kartē ↗";
			go.target = "_blank";
			go.rel = "noopener noreferrer";
			for (const child of [name,value,info,go,star]) item.appendChild(child);
			result.appendChild(item);
		}
	}
	route.onclick = async () => {
		if (!origin || pending) return;
		const request = ++revision;
		const stations = candidates;
		pending = true;
		route.disabled = true;
		message.textContent = "Aprēķina maršrutus…";
		try {
			const trips = await fetchRoadTrips(origin, stations);
			if (revision !== request) return;
			distances = new Map(stations.map((station, i) => [station.id, trips[i]]));
			message.textContent = "Aprēķināts pēc ceļu tīkla abos virzienos.";
		} catch {
			if (revision === request) message.textContent = "Neizdevās iegūt visus maršrutus. Redzi aptuvenu attālumu.";
		} finally {
			pending = false;
			render();
		}
	};
	locate.onclick = () => {
		if (!navigator.geolocation) { message.textContent = "Izvēlies pilsētu."; return; }
		locate.disabled = true;
		const selected = city.value;
		navigator.geolocation.getCurrentPosition(position => {
			locate.disabled = false;
			if (selected !== city.value) return;
			city.value = "";
			origin = {lat: position.coords.latitude, lon: position.coords.longitude};
			resetRoutes();
			message.textContent = "Izmantota pašreizējā atrašanās vieta.";
		}, () => {
			locate.disabled = false;
			message.textContent = "Neizdevās noteikt atrašanās vietu. Izvēlies pilsētu.";
		}, {timeout: 10000});
	};
	city.onchange = () => {
		origin = cities.find(c => c.name === city.value);
		resetRoutes();
	};
	for (const field of [fuel,radius,filter]) field.addEventListener("change",resetRoutes);
	for (const input of [litres,consumption]) input.addEventListener("input", render);
	el<HTMLFormElement>("detour-form").onsubmit = e => e.preventDefault();
}
