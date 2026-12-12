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

/**
 * Forma canónica de un principio activo, igual que `canon_pa` en
 * `CRMPacienteCronico/scripts/catalogo/01_indice_inhrr.py` — las dos mitades tienen que
 * coincidir o el cruce nunca empata.
 *
 * El INHRR escribe "S - CARBOXIMETILCISTEINA" y el catálogo comercial "CARBOXIMETILCISTEINA";
 * sus `principiosActivos[]` mezclan la combinación ("hesperidina - diosmina") con los
 * componentes sueltos. Sin canonizar, el endpoint pedía `s - carboximetilcisteina` y el
 * catálogo tenía `carboximetilcisteina`: cero resultados con los datos correctos.
 */
const SALES = [
	"clorhidrato",
	"bromhidrato",
	"mesilato",
	"besilato",
	"maleato",
	"succinato",
	"fumarato",
	"tartrato",
	"citrato",
	"acetato",
	"fosfato",
	"sulfato",
	"nitrato",
	"carbonato",
	"bromuro",
	"cloruro",
	"dihidrato",
	"monohidrato",
	"trihidratado",
	"hemihidrato",
	"anhidro",
	"sodico",
	"sodica",
	"potasico",
	"potasica",
	"calcico",
	"calcica",
	"magnesico",
];

export function canonizarPA(pa: string): string {
	let t = (pa || "")
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	t = t.replace(/^(\(\s*[srld]\s*\)|[srld]\s*-\s*)/, "").trim();
	let cambio = true;
	while (cambio) {
		cambio = false;
		for (const sal of SALES) {
			for (const patron of [
				new RegExp(`\\s+${sal}$`),
				new RegExp(`^\\s*${sal}\\s+de\\s+`),
				new RegExp(`\\s+de\\s+${sal}$`),
			]) {
				const nuevo = t.replace(patron, " ").replace(/\s+/g, " ").trim();
				if (nuevo !== t && nuevo.length >= 5) {
					t = nuevo;
					cambio = true;
				}
			}
		}
	}
	return t.replace(/^[\s-]+|[\s-]+$/g, "");
}

/** Distancia de edición (Levenshtein) — para no confundir "fentioina" con FENTICONAZOL. */
function levenshtein(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	if (!m) return n;
	if (!n) return m;
	let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
	for (let i = 1; i <= m; i++) {
		const cur: number[] = [i];
		for (let j = 1; j <= n; j++) {
			const costo = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
			cur[j] = Math.min(
				(prev[j] ?? 0) + 1,
				(cur[j - 1] ?? 0) + 1,
				(prev[j - 1] ?? 0) + costo,
			);
		}
		prev = cur;
	}
	return prev[n] ?? 0;
}

/**
 * Resuelve el principio activo canónico de lo que pidió el cliente.
 *
 * No basta el primer resultado de `buscarMedicamentoOficial`: "metformina 850 mg" devuelve
 * primero METFORMINA + GLIBENCLAMIDA (500/2,5) porque el prefijo coincide. Se desambigua con
 * la dosis y con los componentes que el término menciona, y ante la duda se prefiere el
 * monofármaco.
 *
 * La corrección de typos NO puede quedarse con el primer prefijo: al acortar "fentioina" a
 * "fenti", el registro devuelve FENTICONAZOL (antifúngico) antes que FENITOINA. Por eso los
 * candidatos se puntúan por distancia de edición contra lo que escribió el cliente y se exige
 * una similitud mínima; si ninguno la alcanza, no hay principio activo (mejor no ofrecer nada
 * que ofrecer otro fármaco).
 */
export async function resolverPrincipioActivo(termino: string): Promise<{
	principiosActivos: string[];
	dosis: { valor: number; unidad: string } | null;
	origen: string;
} | null> {
	const t = normalize(termino);
	if (!t) return null;

	// LA DOSIS SE LEE DEL TÉRMINO CRUDO, NUNCA DEL NORMALIZADO.
	//
	// `normalize()` convierte todo lo que no sea [a-z0-9] en ESPACIO, así que «12.5 mg» llega
	// como «12 5 mg» y el regex se quedaba con «5 mg»: la dosis pedida se convertía en 5 mg.
	// Consecuencia medida (provider 36, 2026-12-12): «hidroclorotiazida 12.5 mg» devolvía
	// `alternativas: []` aunque el catálogo tiene DOS presentaciones de 12.5 mg, y el agente
	// solo podía mostrar una. Toda dosis decimal —12.5, 6.25, 2.5, 0.05— caía igual.
	const md = (termino || "").match(/(\d+(?:[.,]\d+)?)\s*(mg|mgs|gr|g|ml|ui|%)/i);
	const dosis =
		md?.[1] && md?.[2]
			? {
					valor: Number.parseFloat(md[1].replace(",", ".")),
					unidad: md[2].toLowerCase().replace(/mgs?$/, "mg").replace(/gr$/, "g"),
				}
			: null;

	const tokens = new Set(t.split(" ").filter((x) => x.length >= 3));

	const candidatas: { nombre: string; pas: string[]; dist: number }[] = [];
	// TOLERANCIA A TYPOS. Acortar el prefijo NO sirve para errores en el medio: con "fenti"
	// el registro devuelve FENTICONAZOL y FENTIMED (orden alfabético, y el límite los corta
	// antes de llegar a FENITOINA). Se generan VARIANTES del token —transposiciones y
	// borrados, que cubren los typos reales de un dedo en el móvil— y se prueban como
	// prefijo completo. "fentioina" → transponer i/o → "fenitoina" → match exacto.
	const tokens0 = termino.trim().split(/\s+/);
	const primero = normalize(tokens0[0] ?? "");
	const variantes = new Set<string>();
	if (primero.length >= 4) {
		variantes.add(primero);
		for (let i = 0; i < primero.length - 1; i++) {
			variantes.add(
				primero.slice(0, i) +
					primero[i + 1] +
					primero[i] +
					primero.slice(i + 2),
			);
		}
		for (let i = 0; i < primero.length; i++) {
			variantes.add(primero.slice(0, i) + primero.slice(i + 1));
		}
	}
	const consultas = [termino, ...variantes].slice(0, 14);

	for (const consulta of consultas) {
		const q = (consulta || "").trim();
		if (q.length < 3) continue;
		for (const m of await buscarMedicamentoOficial(q, 8)) {
			// PRIMERO canonizar el string completo ("S - CARBOXIMETILCISTEINA" → el prefijo
			// estereoquímico "S -" se come AQUÍ), y solo después separar combinaciones: si se
			// separa primero, el "S" queda como si fuera un principio activo propio y el
			// endpoint pide ["s","carboximetilcisteina"], que nunca empata con el catálogo.
			const pas = (m.principiosActivos ?? [])
				.map(canonizarPA)
				.flatMap((limpio) => limpio.split(/\s-\s/).map(canonizarPA))
				.filter((x) => x.length >= 4 && !/^[srld]$/.test(x))
				.filter((v, i, a) => a.indexOf(v) === i);
			if (!pas.length) continue;
			const nombreNorm = normalize(m.nombre);
			const marca = nombreNorm.split(" ")[0] ?? "";
			const dist = primero ? levenshtein(primero, marca) : 0;
			candidatas.push({ nombre: nombreNorm, pas, dist });
		}
		if (candidatas.length) break;
	}
	if (!candidatas.length) return null;

	// El término tiene que PARECERSE al nombre de la ficha. 0.34 es holgado para typos reales
	// ("fentioina"→"fenitoina" = 0.22) y corta los parecidos falsos ("vivacina"→"vitamina" =
	// 0.375). Sin esta criba, "fenti" arrastraba FENTICONAZOL y el agente ofrecía otro fármaco.
	const afinidad = (c: { dist: number }) =>
		c.dist / Math.max(primero.length, 1);
	const cercanas = candidatas.filter((c) => afinidad(c) <= 0.34);
	if (!cercanas.length) return null;
	const minimaDist = Math.min(...cercanas.map((c) => c.dist));
	let filtradas = cercanas.filter((c) => c.dist === minimaDist);
	if (dosis) {
		const conDosis = filtradas.filter((c) => {
			const m = c.nombre.match(/(\d+(?:[.,]\d+)?)\s*(mg|g|ml|ui|%)/);
			return (
				m?.[1] &&
				Math.abs(Number.parseFloat(m[1].replace(",", ".")) - dosis.valor) < 1e-6
			);
		});
		if (conDosis.length) filtradas = conDosis;
	}

	// 2) componente mencionado en el término ("metformina sitagliptina")
	const mencionados = new Set<string>();
	for (const c of filtradas)
		for (const p of c.pas) if (tokens.has(p)) mencionados.add(p);
	if (mencionados.size) {
		const conMencionados = filtradas.filter((c) =>
			[...mencionados].every((p) => c.pas.includes(p)),
		);
		if (conMencionados.length) filtradas = conMencionados;
	}

	// 3) monofármaco frente a combinaciones
	filtradas = [...filtradas].sort((a, b) => a.pas.length - b.pas.length);
	const mejor = filtradas[0];
	if (!mejor) return null;
	return { principiosActivos: mejor.pas, dosis, origen: mejor.nombre };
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
