import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import { buscarMedicamentoOficial } from "@/server/catalog/inhrr";

export const dynamic = "force-dynamic";

/**
 * GET /api/bot/medicamento-oficial?nombre=loganil&limit=5
 *
 * Resuelve el PRINCIPIO ACTIVO de un producto en el catálogo oficial del INHRR
 * (`medicamentos_inhrr`). El agente lo usa cuando el cliente pide un equivalente
 * —"mismos componentes", "lo mismo pero de 100 ml"— de un producto que la farmacia
 * no tiene: con el principio activo se busca el equivalente en el catálogo del tenant.
 *
 * Autenticado con X-API-Key (el agente externo), igual que /api/bot/products.
 */
export async function GET(req: Request) {
	const env = getEnv();
	if (!env.BOT_API_KEY) {
		return Response.json({ error: "bot_disabled" }, { status: 401 });
	}
	const key = req.headers.get("x-api-key");
	if (!key || key.length < 16) {
		return Response.json({ error: "unauthorized" }, { status: 401 });
	}
	const a = Buffer.from(env.BOT_API_KEY);
	const b = Buffer.from(key);
	if (a.length !== b.length || !timingSafeEqual(a, b)) {
		return Response.json({ error: "unauthorized" }, { status: 401 });
	}

	const url = new URL(req.url);
	const nombre = (url.searchParams.get("nombre") ?? "").trim();
	const limitRaw = Number(url.searchParams.get("limit") ?? "5");
	const limit = Number.isFinite(limitRaw)
		? Math.min(Math.max(limitRaw, 1), 10)
		: 5;

	if (!nombre) {
		return Response.json({ medicamentos: [] }, { status: 200 });
	}

	try {
		const medicamentos = await buscarMedicamentoOficial(nombre, limit);
		return Response.json({ medicamentos });
	} catch (e) {
		return Response.json(
			{
				medicamentos: [],
				error: (e as Error).message?.slice(0, 120) ?? "error",
			},
			{ status: 200 },
		);
	}
}
