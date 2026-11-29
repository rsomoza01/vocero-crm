/**
 * Catálogo OFICIAL del INHRR (SISMED) en Firestore.
 *
 * Colección `medicamentos_inhrr` del proyecto `genteapp-cupones`: 10.797 registros con
 * nombre, principio activo, fórmula, indicaciones y posología extraídos del certificado de
 * Condiciones de Comercialización.
 *
 * Para qué sirve aquí: el cliente pide un producto que la farmacia NO tiene y dice
 * "mismos componentes" / "lo mismo pero de 100 ml". El agente necesita saber qué
 * principio activo tiene ese producto para buscar el equivalente en el catálogo del
 * tenant. Sin esta consulta, la respuesta dependía de que el modelo recordara la
 * composición (y G5 lo veta cuando no hay respaldo).
 */
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { type Firestore, getFirestore } from "firebase-admin/firestore";
import { getEnv } from "@/lib/env";

export type MedicamentoOficial = {
	ef: string;
	nombre: string;
	principioActivo: string;
	principiosActivos: string[];
	formaFarmaceutica: string;
	concentracion: string;
	indicaciones: string;
	posologia: string;
	vigente: boolean;
};

let _db: Firestore | null = null;

function firestore(): Firestore | null {
	const env = getEnv();
	if (
		!env.FIREBASE_PROJECT_ID ||
		!env.FIREBASE_CLIENT_EMAIL ||
		!env.FIREBASE_PRIVATE_KEY
	) {
		return null;
	}
	if (!_db) {
		// App propia con nombre fijo: no choca con la que inicializa catalog/firebase.
		const app =
			getApps().find((a) => a.name === "inhrr") ??
			initializeApp(
				{
					credential: cert({
						projectId: env.FIREBASE_PROJECT_ID,
						clientEmail: env.FIREBASE_CLIENT_EMAIL,
						privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
					}),
				},
				"inhrr",
			);
		_db = getFirestore(app);
	}
	return _db;
}

/** Sin tildes, minúsculas, espacios simples — igual que se guardó en Firestore. */
export function normalize(s: string): string {
	return (s || "")
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function toDoc(id: string, d: Record<string, unknown>): MedicamentoOficial {
	return {
		ef: String(d.ef ?? ""),
		nombre: String(d.nombre ?? ""),
		principioActivo: String(d.principioActivo ?? ""),
		principiosActivos: Array.isArray(d.principiosActivos)
			? (d.principiosActivos as string[])
			: [],
		formaFarmaceutica: String(d.formaFarmaceutica ?? ""),
		concentracion: String(d.concentracion ?? ""),
		indicaciones: String(d.indicaciones ?? ""),
		posologia: String(d.posologia ?? ""),
		vigente: d.vigente === true,
	};
}

/**
 * Busca el registro oficial de un producto por su nombre comercial.
 *
 * Estrategia: prefijo sobre `nombreNormalizado` (la primera palabra es la marca; el resto
 * suele ser dosis y forma). Devuelve como máximo `limit` resultados, priorizando vigentes.
 */
export async function buscarMedicamentoOficial(
	nombre: string,
	limit = 5,
): Promise<MedicamentoOficial[]> {
	const db = firestore();
	if (!db || !nombre) return [];

	const n = normalize(nombre);
	if (!n) return [];
	const token = n.split(" ")[0];

	const col = db.collection("medicamentos_inhrr");
	const salida: MedicamentoOficial[] = [];
	const vistos = new Set<string>();

	const push = (id: string, d: Record<string, unknown>) => {
		if (vistos.has(id) || salida.length >= limit) return;
		vistos.add(id);
		salida.push(toDoc(id, d));
	};

	// 1) coincidencia EXACTA con el nombre normalizado
	try {
		const exacto = await col
			.where("nombreNormalizado", "==", n)
			.limit(limit)
			.get();
		for (const doc of exacto.docs) push(doc.id, doc.data());
	} catch {
		/* índice/consulta no disponible: se sigue con el prefijo */
	}

	// 2) PREFIJO por la marca ("loganil", "gulaper")
	if (salida.length < limit) {
		try {
			const pre = await col
				.where("nombreNormalizado", ">=", token)
				.where("nombreNormalizado", "<=", `${token}\uf8ff`)
				.limit(limit * 2)
				.get();
			// vigentes primero, sin descartar los históricos
			const filas = pre.docs
				.map((doc) => ({
					id: doc.id,
					d: doc.data() as Record<string, unknown>,
				}))
				.sort(
					(a, b) => Number(b.d.vigente === true) - Number(a.d.vigente === true),
				);
			for (const f of filas) push(f.id, f.d);
		} catch {
			/* nada */
		}
	}

	return salida;
}
