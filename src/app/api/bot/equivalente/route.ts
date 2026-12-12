import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import {
	buscarEquivalentes,
	resumenPresentaciones,
	SINONIMOS_PRESENTACION,
} from "@/server/catalog/firebase";
import { resolverPrincipioActivo } from "@/server/catalog/inhrr";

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

	// Principio activo: el registro oficial resuelve y DESAMBIGUA (dosis + componentes). Sin
	// esto, "metformina 850 mg" tomaba la primera ficha del prefijo —METFORMINA +
	// GLIBENCLAMIDA 500/2,5— y el cruce pedía la molécula equivocada.
	const resuelto = await resolverPrincipioActivo(termino);

	if (!resuelto || resuelto.principiosActivos.length === 0) {
		return Response.json({
			termino,
			principioActivo: [],
			alternativas: [],
			sin_equivalente: true,
			motivo: "sin_principio_activo",
		});
	}

	const principios = resuelto.principiosActivos;
	const origen = resuelto.origen;

	// La dosis del término CRUDO manda; `resuelto.dosis` es el respaldo (y hasta hoy podía
	// venir mal: `normalize()` parte «12.5» en «12 5» y se leía 5 mg).
	const alternativas = await buscarEquivalentes(
		providerId,
		principios,
		dosis ?? resuelto.dosis,
		forma,
		limit,
	);

	// Cuántas presentaciones tiene el catálogo de esa molécula (sin filtrar dosis ni forma) y
	// cómo se reparten por DOSIS: el agente avisa con esto cuando muestra menos de las que hay,
	// distinguiendo «3 marcas de 12.5 mg» de «también hay 25 mg».
	const { total: totalEquivalentes, porDosis } = await resumenPresentaciones(
		providerId,
		principios,
	);

	return Response.json({
		termino,
		principioActivo: principios,
		origenPa: origen,
		dosis,
		forma,
		alternativas,
		totalEquivalentes,
		presentaciones: { total: totalEquivalentes, porDosis },
		// Sin dosis pedida no se puede afirmar equivalencia exacta: el agente debe preguntar
		// o presentar la alternativa como "otra presentación", nunca como la misma.
		sin_equivalente: alternativas.length === 0,
	});
}
