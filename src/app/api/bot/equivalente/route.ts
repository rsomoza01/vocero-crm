import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import {
	buscarEquivalentes,
	SINONIMOS_PRESENTACION,
} from "@/server/catalog/firebase";
import { buscarMedicamentoOficial } from "@/server/catalog/inhrr";

export const dynamic = "force-dynamic";

/**
 * GET /api/bot/equivalente?providerId=36&termino=fentioina+100+mg+tabletas
 *
 * Cuando el inventario del provider no tiene el medicamento por nombre, el agente pregunta
 * aquí: se resuelve el PRINCIPIO ACTIVO en el registro oficial (`medicamentos_inhrr`) y se
 * busca en el catálogo ENRIQUECIDO del propio provider un producto con el mismo PA, la misma
 * dosis y la misma forma.
 *
 * El catálogo se enriquece una vez (`scripts/catalogo/02_enriquecer.py` en CRMPacienteCronico)
 * porque el 66 % de los títulos no trae dosis y el 98 % no trae principio activo.
 *
 * Reglas duras: dosis distinta NO es equivalente; set de PA distinto (combinaciones) tampoco.
 */
export async function GET(req: Request) {
	const env = getEnv();
	if (!env.BOT_API_KEY) {
		return Response.json({ error: "bot_disabled" }, { status: 401 });
	}
	const key = req.headers.get("x-api-key");
	if (!key || key.length < 16 || !env.BOT_API_KEY) {
		return Response.json({ error: "unauthorized" }, { status: 401 });
	}
	const a = Buffer.from(env.BOT_API_KEY);
	const b = Buffer.from(key);
	if (a.length !== b.length || !timingSafeEqual(a, b)) {
		return Response.json({ error: "unauthorized" }, { status: 401 });
	}

	const url = new URL(req.url);
	const providerId = (url.searchParams.get("providerId") ?? "").trim();
	const termino = (url.searchParams.get("termino") ?? "").trim();
	const limitRaw = Number(url.searchParams.get("limit") ?? "3");
	const limit = Number.isFinite(limitRaw)
		? Math.min(Math.max(limitRaw, 1), 5)
		: 3;

	if (!providerId || !termino) {
		return Response.json({
			principioActivo: [],
			alternativas: [],
			sin_equivalente: true,
			motivo: "faltan_parametros",
		});
	}

	const norm = (s: string) =>
		s
			.toLowerCase()
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/\s+/g, " ")
			.trim();

	const t = norm(termino);

	// Dosis pedida: "100 mg", "500mg", "5 mg". Es la que manda en el cruce.
	const md = t.match(/(\d+(?:[.,]\d+)?)\s*(mg|mgs|gr|g|ml|ui|%)/);
	const mdValor = md?.[1];
	const mdUnidad = md?.[2];
	const dosis =
		mdValor && mdUnidad
			? {
					valor: Number.parseFloat(mdValor.replace(",", ".")),
					unidad: mdUnidad.replace(/mgs?$/, "mg").replace(/gr$/, "g"),
				}
			: null;

	// Forma pedida, con los mismos sinónimos que usa el buscador del catálogo.
	let forma: string | null = null;
	for (const token of t.split(/\s+/)) {
		const canon = SINONIMOS_PRESENTACION[token];
		if (canon) {
			forma = canon;
			break;
		}
	}

	// Principio activo: el registro oficial primero (nombre completo), después el primer
	// token (tolera que el cliente escriba solo la marca).
	let principios: string[] = [];
	let origen = "";
	for (const consulta of [termino, termino.split(/\s+/)[0] ?? ""]) {
		const q = consulta.trim();
		if (q.length < 3) continue;
		const oficiales = await buscarMedicamentoOficial(q, 5);
		const conPA = oficiales.find((m) => (m.principiosActivos ?? []).length > 0);
		if (conPA) {
			principios = conPA.principiosActivos.map(norm);
			origen = conPA.nombre;
			break;
		}
	}

	if (principios.length === 0) {
		return Response.json({
			termino,
			principioActivo: [],
			alternativas: [],
			sin_equivalente: true,
			motivo: "sin_principio_activo",
		});
	}

	const alternativas = await buscarEquivalentes(
		providerId,
		principios,
		dosis,
		forma,
		limit,
	);

	return Response.json({
		termino,
		principioActivo: principios,
		origenPa: origen,
		dosis,
		forma,
		alternativas,
		// Sin dosis pedida no se puede afirmar equivalencia exacta: el agente debe preguntar
		// o presentar la alternativa como "otra presentación", nunca como la misma.
		sin_equivalente: alternativas.length === 0,
	});
}
