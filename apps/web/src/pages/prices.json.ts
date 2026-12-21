import { env } from "cloudflare:workers";
import { getLatestFuelPrices } from "../lib/prices";

export async function GET() {
	const rows = await getLatestFuelPrices(env.DB);
	return Response.json(rows.map(({product, label, prices}) => ({
		product, label, prices: prices.map(({networkId, networkName, priceMilli}) => ({networkId, networkName, priceMilli})),
	})), { headers: { "Cache-Control": "no-store" } });
}
