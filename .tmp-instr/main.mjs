// .tmp-instr/fb.ts
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// src/lib/env.ts
import { z } from "zod";
var envSchema = z.object({
  APP_BASE_URL: z.string().url(),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(16),
  ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, {
    message: "ENCRYPTION_KEY debe ser 32 bytes en base64 (genera con: openssl rand -base64 32)"
  }),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(8),
  META_APP_SECRET: z.string().optional(),
  // Nombre NEUTRO de la instancia, para las pantallas que se ven ANTES de
  // autenticar (el login). Sin esto caían al branding de una organización
  // arbitraria (un `LIMIT 1`), así que el login mostraba el nombre de una
  // farmacia concreta en vez de la marca del servicio.
  INSTANCE_BRAND_NAME: z.string().min(1).default("Gentefarma"),
  META_GRAPH_API_VERSION: z.string().default("v25.0"),
  META_GRAPH_BASE_URL: z.string().url().default("https://graph.facebook.com"),
  // Canal de WhatsApp: "meta" (Cloud API) o "evolution" (Evolution GO/API).
  CHANNEL_PROVIDER: z.enum(["meta", "evolution"]).default("meta"),
  // Evolution GO/API (solo si CHANNEL_PROVIDER=evolution).
  EVOLUTION_BASE_URL: z.string().url().optional(),
  // Token de la instancia de Evolution (header apikey para envío).
  EVOLUTION_INSTANCE_TOKEN: z.string().optional(),
  OPENROUTER_API_TOKEN: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api"),
  OPENROUTER_MODEL: z.string().optional(),
  OPENROUTER_JUDGE_MODEL: z.string().optional(),
  ALLOW_SIGNUP: z.string().optional(),
  AGENT_COALESCE_MS: z.coerce.number().int().min(0).default(6e3),
  WA_MOCK_ENABLED: z.string().optional(),
  // API key de un cerebro externo que conduzca la conversación por /api/bot/*.
  // Sin ella, toda esa superficie responde 401.
  BOT_API_KEY: z.string().optional(),
  // URL base del agente externo (nea-agent) para los proxies de Analítica y
  // Pacientes crónicos. El CRM llama a nea-agent con X-API-Key = BOT_API_KEY.
  NEA_AGENT_URL: z.string().default("https://nea-agent-production.up.railway.app"),
  // SSO desde el SAAS (app.gentefarma.com): secreto compartido para firmar
  // los links de login directo. Sin él, /api/auth/sso responde 404.
  SSO_SHARED_SECRET: z.string().optional(),
  // Origen permitido para CORS del SSO (el SAAS). Default: app.gentefarma.com.
  SSO_ALLOWED_ORIGIN: z.string().default("https://app.gentefarma.com"),
  // Catálogo de medicamentos en Firebase Firestore (multi-tenant).
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
  FIREBASE_COLLECTION_PRODUCTS: z.string().default("products-providers"),
  FIREBASE_COLLECTION_PROVIDERS: z.string().default("provider"),
  // 008: volumen local de adjuntos (constitución II: sin S3/R2).
  MEDIA_DIR: z.string().default("./.dev-media"),
  NODE_ENV: z.string().default("development")
});
var BUILD_PLACEHOLDERS = {
  APP_BASE_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://build:build@localhost:5432/build",
  BETTER_AUTH_SECRET: "placeholder-build-secret",
  ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  META_WEBHOOK_VERIFY_TOKEN: "placeholder-verify-token"
};
var cached = null;
function getEnv() {
  if (cached) return cached;
  const isBuild = process.env.NEXT_PHASE === "phase-production-build";
  const source = isBuild ? { ...BUILD_PLACEHOLDERS, ...stripEmpty(process.env) } : stripEmpty(process.env);
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new Error(
      `Variables de entorno inv\xE1lidas o faltantes:
  ${missing}
Revisa .env.example para la gu\xEDa de cada variable.`
    );
  }
  cached = parsed.data;
  return cached;
}
function stripEmpty(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== void 0 && v !== "") out[k] = v;
  }
  return out;
}

// .tmp-instr/fb.ts
var _app = null;
var _db = null;
var _tasaCache = null;
function firestore() {
  const env = getEnv();
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    return null;
  }
  if (!_db) {
    if (!_app) {
      _app = initializeApp({
        credential: cert({
          projectId: env.FIREBASE_PROJECT_ID,
          clientEmail: env.FIREBASE_CLIENT_EMAIL,
          privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n")
        })
      });
    }
    _db = getFirestore(_app);
  }
  return _db;
}
function normalize(s) {
  return (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
}
var GENERIC_PRESENTACION = /* @__PURE__ */ new Set([
  "susp",
  "jarabe",
  "gotas",
  "gota",
  "crema",
  "unguento",
  "polvo",
  "tableta",
  "tabletas",
  "tab",
  "comprimido",
  "comprimidos",
  "capsula",
  "capsulas",
  "cap",
  "ampolla",
  "ampollas",
  "amp",
  "frasco",
  "frascos",
  "inyectable",
  "inyect",
  "solucion",
  "suspension",
  "oral",
  "topica",
  "topico",
  "pediatrico",
  "pediatrica",
  "ped",
  "x",
  "mg",
  "ml",
  "gr",
  "g",
  "ui",
  "mcg",
  "por",
  "de",
  "con",
  "y",
  "e",
  "o",
  "a",
  "el",
  "la",
  "los",
  "las",
  "para",
  "uso",
  "im",
  "iv",
  "comp",
  "tab",
  "sob",
  "sobre",
  "sobres",
  "blister",
  "unidad",
  "unidades",
  "caja",
  "cajas",
  "frasco",
  "vial",
  "viales",
  "crema",
  "unguento",
  "pomada",
  "gel",
  "locion",
  "lotion"
]);
var NO_DISTINTIVO = /* @__PURE__ */ new Set([
  "clorhidrato",
  "clorhidrat",
  "hidrocloruro",
  "hidroclorato",
  "sodico",
  "sodica",
  "potasico",
  "potasica",
  "calcio",
  "magnesio",
  "sulfato",
  "fosfato",
  "citrato",
  "maleato",
  "fumarato",
  "acetato",
  "nitrato",
  "bicarbonato",
  "carbonato",
  "genven",
  "calox",
  "biotech",
  "elter",
  "tiares",
  "valmorca",
  "elmor",
  "rowe",
  "vargas",
  "cofasa",
  "siegfried",
  "pharmetique",
  "angelus",
  "leti",
  "polinac",
  "fsi",
  "zakimed",
  "drotafarma",
  "hm",
  "kplus",
  "kmplus",
  "sante",
  "meyer",
  "ronava",
  "gencer",
  "spefar",
  "arte",
  "medico",
  "ponce",
  "benzo",
  "kimiceg",
  "nivea",
  "caloxp"
]);
var ACCESORIO = /* @__PURE__ */ new Set([
  "aguja",
  "agujas",
  "jeringa",
  "jeringas",
  "hisopo",
  "hisopos",
  "algodon",
  "algod\xF3n",
  "gasa",
  "gasas",
  "venda",
  "vendas",
  "esparadrapo",
  "guante",
  "guantes",
  "mascarilla",
  "mascarillas",
  "tapaboca",
  "barbijo",
  "agua",
  "suerofisiologico",
  "suero",
  "sonda",
  "sondas",
  "cateter",
  "cateteres",
  "cat\xE9ter",
  "cat\xE9teres",
  "torniquete",
  "bajalengua",
  "bajalenguas",
  "cotonete",
  "cotonetes",
  "torunda",
  "torundas",
  "aposito",
  "ap\xF3sitos",
  "apositos",
  "cura",
  "curitas",
  "banda",
  "bandas",
  "tela",
  "telas",
  "tijera",
  "tijeras",
  "pinza",
  "pinzas",
  "f\xF3rceps",
  "forceps",
  "bisturi",
  "bistur\xED",
  "lanceta",
  "lancetas",
  "termometro",
  "term\xF3metro",
  "tensi\xF3metro",
  "tensiometro",
  "glucometro",
  "gluc\xF3metro",
  "oximetro",
  "ox\xEDmetro",
  "nebulizador",
  "inhalador",
  "c\xE1nula",
  "canula",
  "c\xE1nulas",
  "canulas",
  "manguera",
  "mangueras",
  "bolsa",
  "bolsas",
  "frasco",
  "frascos",
  "envase",
  "envases",
  "recipiente",
  "recipientes",
  "vaso",
  "vasos",
  "copa",
  "copas",
  "pajilla",
  "pajillas",
  "popote",
  "popotes",
  "servilleta",
  "servilletas",
  "toalla",
  "toallas",
  "papel",
  "papeles",
  "toallita",
  "toallitas",
  "pa\xF1al",
  "pa\xF1ales",
  "panal",
  "panales",
  "esponja",
  "esponjas",
  "cepillo",
  "cepillos",
  "peine",
  "peines",
  "cortau\xF1as",
  "lima",
  "limas",
  "espejo",
  "espejos",
  "lupa",
  "lupas",
  "gotero",
  "goteros",
  "cuentagotas",
  "pomada",
  "pomadas",
  "unguento",
  "ung\xFCento",
  "crema",
  "cremas",
  "gel",
  "geles",
  "locion",
  "loci\xF3n",
  "lociones",
  "shampoo",
  "shamp\xFA",
  "jabon",
  "jab\xF3n",
  "jabones",
  "desinfectante",
  "desinfectantes",
  "alcohol",
  "alcoholes",
  "peroxido",
  "per\xF3xido",
  "yodo",
  "povidona",
  "clorhexidina",
  "merthiolate",
  "mercurocromo",
  "aguaoxigenada",
  "oxigenada",
  "oxigenado",
  "aguas",
  "heleal",
  "elplacer",
  "guardian",
  "alna",
  "toomey",
  "grossmed",
  "sumedical",
  "alphapharm",
  "alpha",
  "pharm",
  "im",
  "iv",
  "sc",
  "id",
  "ev",
  "subcutanea",
  "subcut\xE1nea",
  "intramuscular",
  "intravenosa",
  "intradermica",
  "intrad\xE9rmica",
  "cortante",
  "cortantes",
  "curva",
  "curvas",
  "recta",
  "rectas",
  "redonda",
  "redondas",
  "triangular",
  "triangulares",
  "sh",
  "ct",
  "ct1",
  "ct-1",
  "sh26",
  "sh26mm",
  "26mm",
  "36mm",
  "35mm",
  "37mm",
  "40mm",
  "45mm",
  "50mm",
  "mm",
  "cm",
  "m",
  "metros",
  "centimetros",
  "cent\xEDmetros"
]);
var SINONIMOS_PRESENTACION = {
  crema: "crema",
  unguento: "crema",
  ung\u00FCento: "crema",
  pomada: "crema",
  gel: "crema",
  locion: "crema",
  loci\u00F3n: "crema",
  jarabe: "jarabe",
  susp: "susp",
  suspension: "susp",
  suspensi\u00F3n: "susp",
  polvo: "polvo",
  gotas: "gotas",
  gota: "gotas",
  capsula: "capsula",
  capsulas: "capsula",
  cap: "capsula",
  tableta: "tableta",
  tabletas: "tableta",
  tab: "tableta",
  comprimido: "tableta",
  comprimidos: "tableta",
  ampolla: "ampolla",
  ampollas: "ampolla",
  amp: "ampolla",
  vial: "vial",
  viales: "vial"
};
var MARCADOR_PRESENTACION = {
  tableta: [
    "tab",
    "tabl",
    "tabla",
    "tableta",
    "tabletas",
    "comp",
    "compred",
    "comprimido",
    "comprimidos",
    "grag",
    "gragea",
    "rec",
    "recubierto",
    "blister"
  ],
  capsula: ["cap", "caps", "capsula", "capsulas", "cps"],
  jarabe: ["jab", "jabe", "jbe", "jarabe", "jarabes"],
  susp: ["susp", "suspension"],
  sobre: ["sob", "sobre", "sobres", "sachet", "granulado"],
  gotas: ["gota", "gotas", "gotero"],
  crema: ["crema", "cremas", "unguento", "pomada", "gel", "locion", "loci\xF3n"],
  inyectable: [
    "amp",
    "ampolla",
    "ampollas",
    "vial",
    "viales",
    "inyect",
    "inyectable"
  ]
};
var NO_ES_JARABE = /* @__PURE__ */ new Set([
  "amp",
  "ampolla",
  "ampollas",
  "vial",
  "viales",
  "inyect",
  "inyectable",
  "crema",
  "cremas",
  "unguento",
  "pomada",
  "gel",
  "locion",
  "jabon",
  "shamp",
  "shampoo",
  "spray",
  "colirio",
  "ovulo",
  "ovulos",
  "supos",
  "supositorio",
  "supositorios",
  "inhalacion",
  "inhalador",
  "aerosol",
  "nasal",
  "oftalmica",
  "otica",
  "enema",
  "lavado"
]);
function tokensPresentacion(nombre) {
  const out = [];
  for (const raw of normalize(nombre).split(/[\s.,/()-]+/)) {
    const t = raw.replace(/[^a-z0-9]/g, "");
    if (!t) continue;
    if (t.startsWith("jab") && t !== "jab" && t !== "jabe" && t !== "jbe") {
      out.push("jabon");
      continue;
    }
    out.push(t);
  }
  return out;
}
function levenshtein(a, b, maxDist) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const prev = new Array(b.length + 1).fill(0);
  const cur = new Array(b.length + 1).fill(0);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const up = prev[j] + 1;
      const left = cur[j - 1] + 1;
      const diag = prev[j - 1] + cost;
      cur[j] = Math.min(up, left, diag);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}
async function tasaBcv() {
  if (_tasaCache && Date.now() - _tasaCache.at < 30 * 60 * 1e3) {
    return _tasaCache.valor;
  }
  const store = firestore();
  if (!store) return 0;
  try {
    const snap = await store.collection("divisabcv").limit(1).get();
    for (const doc of snap.docs) {
      const d = doc.data();
      const v = Number(d.DivisaBs ?? d.tasa ?? d.valor ?? 0);
      if (v > 0) {
        _tasaCache = { at: Date.now(), valor: v };
        return v;
      }
    }
  } catch (e) {
    console.warn("[catalog/firebase] no se pudo leer la tasa BCV:", e);
  }
  return 0;
}
function mapProduct(id, d) {
  const precio = Number(d.ProductPrice ?? d.price ?? 0) || null;
  return {
    id,
    nombre: String(d.ProductTitle ?? d.title ?? d.name ?? ""),
    precio,
    precioBs: null,
    disponible: d.Available !== false && d.StatusId !== "0"
  };
}
async function searchProducts(providerId, q, limit = 20) {
  const store = firestore();
  if (!store) return [];
  const term = normalize(q);
  const tasa = await tasaBcv();
  let snap = await store.collection(getEnv().FIREBASE_COLLECTION_PRODUCTS).where("ProviderId", "==", providerId).limit(5e3).get();
  if (snap.empty && /^\d+$/.test(providerId)) {
    const snapNum = await store.collection(getEnv().FIREBASE_COLLECTION_PRODUCTS).where("ProviderId", "==", Number(providerId)).limit(5e3).get();
    if (!snapNum.empty) {
      console.warn(
        `[catalog] ProviderId "${providerId}" guardado como N\xDAMERO en Firestore (${snapNum.size} productos). Revisar el import de ese tenant.`
      );
      snap = snapNum;
    }
  }
  const exact = [];
  const fuzzyAll = [];
  const fuzzyAny = [];
  const termTokens = term.split(/\s+/).filter((t) => t.length >= 3 && !GENERIC_PRESENTACION.has(t));
  const esNumero = (t) => /\d/.test(t);
  const distintivos = termTokens.filter((t) => !NO_DISTINTIVO.has(t) && !esNumero(t));
  const noDistintivos = termTokens.filter((t) => NO_DISTINTIVO.has(t) && !esNumero(t));
  const accesorios = termTokens.filter((t) => ACCESORIO.has(t) && !esNumero(t));
  const farmacos = distintivos.filter((t) => !ACCESORIO.has(t));
  const presionadas = /* @__PURE__ */ new Set();
  for (const t of term.split(/\s+/)) {
    const canon = SINONIMOS_PRESENTACION[t];
    if (canon) presionadas.add(canon);
  }
  const quierePresentacion = presionadas.size > 0;
  const presentacionTokensQuery = /* @__PURE__ */ new Set();
  for (const canon of presionadas) {
    presentacionTokensQuery.add(canon);
    for (const [k, v] of Object.entries(SINONIMOS_PRESENTACION)) {
      if (v === canon) presentacionTokensQuery.add(k);
    }
    for (const m of MARCADOR_PRESENTACION[canon] ?? []) {
      presentacionTokensQuery.add(m);
    }
  }
  const dosisPedidas = /* @__PURE__ */ new Set();
  for (const m of term.matchAll(/(\d+(?:[.,]\d+)?)\s*(mg|mcg|gr|g|ml|cc|ui|ui\.|u\.i\.)/g)) {
    dosisPedidas.add(`${m[1].replace(",", ".")}${m[2].replace(/\./g, "")}`);
  }
  const quiereDosis = dosisPedidas.size > 0;
  const unidadesDosis = ["mg", "mcg", "gr", "g", "ml", "cc", "ui"];
  const tieneDosis = (nombre) => {
    if (!quiereDosis) return true;
    const n = normalize(nombre);
    for (const m of n.matchAll(/(\d+(?:[.,]\d+)?)\s*([a-z.]+)/g)) {
      const num = m[1].replace(",", ".");
      const unidad = m[2].replace(/\./g, "");
      const unidadCanon = unidadesDosis.includes(unidad) ? unidad === "gr" ? "g" : unidad : null;
      if (!unidadCanon) continue;
      const clave = `${num}${unidadCanon}`;
      const clavePegada = `${num}${unidad}`;
      if (dosisPedidas.has(clave) || dosisPedidas.has(clavePegada)) return true;
    }
    return false;
  };
  const tienePresentacion = (nombre) => {
    if (!quierePresentacion) return true;
    const toks = tokensPresentacion(nombre);
    const tokSet = new Set(toks);
    for (const canon of presionadas) {
      const marcadores = MARCADOR_PRESENTACION[canon];
      if (!marcadores) continue;
      if (toks.some((t) => marcadores.includes(t))) return true;
      if (canon === "jarabe") {
        const esLiquido = tokSet.has("ml") || tokSet.has("cc") || tokSet.has("lt");
        const esSolido = MARCADOR_PRESENTACION.tableta.some((m) => tokSet.has(m)) || MARCADOR_PRESENTACION.capsula.some((m) => tokSet.has(m));
        const excluido = toks.some((t) => NO_ES_JARABE.has(t));
        if (esLiquido && !esSolido && !excluido) return true;
      }
    }
    return false;
  };
  const conPresentacion = [];
  const letrasTokens = termTokens.filter((t) => !esNumero(t));
  const consolidados = [];
  for (let i = 0; i + 1 < letrasTokens.length; i++) {
    consolidados.push(letrasTokens[i] + letrasTokens[i + 1]);
  }
  const requeridos = letrasTokens.filter((t) => !NO_DISTINTIVO.has(t));
  const cumpleFiltros = (nombre) => tienePresentacion(nombre) && tieneDosis(nombre);
  for (const doc of snap.docs) {
    const p = mapProduct(doc.id, doc.data());
    const hay = normalize(p.nombre);
    if (!hay) continue;
    const hayTokens = hay.split(/\s+/);
    const termEsPalabraCompleta = hayTokens.includes(term) || ` ${hay} `.includes(` ${term} `);
    const substringSeguro = hay.includes(term) && (term.length >= 6 || termEsPalabraCompleta);
    if (substringSeguro || hayTokens.some((t) => t.startsWith(term)) || consolidados.some((c) => c.length >= 4 && hay.includes(c))) {
      if (cumpleFiltros(p.nombre)) exact.push(p);
      else conPresentacion.push(p);
      continue;
    }
    const calificadores = (farmacos.length > 0 ? farmacos : accesorios).filter((t) => !presentacionTokensQuery.has(t));
    if (calificadores.length === 0) continue;
    let score = 0;
    let matchedDistintivo = false;
    for (const qt of calificadores) {
      const maxD = 1;
      for (const ht of hayTokens) {
        if (ht.length < 3) continue;
        if (levenshtein(qt, ht, maxD) <= maxD) {
          score += 1;
          matchedDistintivo = true;
          break;
        }
      }
    }
    if (!matchedDistintivo) continue;
    for (const qt of accesorios) {
      if (hay.includes(qt)) score += 0.5;
    }
    for (const qt of noDistintivos) {
      if (hay.includes(qt)) score += 0.5;
    }
    for (const qt of termTokens) {
      const canon = SINONIMOS_PRESENTACION[qt];
      if (canon && hayTokens.some((ht) => SINONIMOS_PRESENTACION[ht] === canon)) {
        score += 0.5;
      }
    }
    let matchedTokens = 0;
    for (const qt of requeridos) {
      const hit = hay.includes(qt) || hayTokens.some((ht) => ht.length >= 3 && levenshtein(ht, qt, 1) <= 1);
      if (hit) matchedTokens += 1;
    }
    const entry = { p, score };
    if (requeridos.length > 1 && matchedTokens === requeridos.length) {
      if (cumpleFiltros(p.nombre)) fuzzyAll.push(entry);
      else conPresentacion.push(p);
    } else {
      if (cumpleFiltros(p.nombre)) fuzzyAny.push(entry);
      else conPresentacion.push(p);
    }
  }
  console.log(
    "[INSTR] term=",
    JSON.stringify(term),
    "termTokens=",
    termTokens,
    "distintivos=",
    distintivos,
    "noDist=",
    noDistintivos,
    "farmacos=",
    farmacos,
    "requeridos=",
    requeridos,
    "| exact=",
    exact.length,
    "fuzzyAll=",
    fuzzyAll.length,
    "fuzzyAny=",
    fuzzyAny.length
  );
  console.log("[INSTR] fuzzyAny:", fuzzyAny.map((f) => f.p.nombre.slice(0, 40)));
  console.log("[INSTR] fuzzyAll:", fuzzyAll.map((f) => f.p.nombre.slice(0, 40)));
  let out;
  if (exact.length) {
    out = exact;
  } else if (fuzzyAll.length) {
    fuzzyAll.sort((a, b) => b.score - a.score || (a.p.precio ?? Infinity) - (b.p.precio ?? Infinity));
    out = fuzzyAll.map((f) => f.p);
  } else if (fuzzyAny.length) {
    fuzzyAny.sort((a, b) => b.score - a.score || (a.p.precio ?? Infinity) - (b.p.precio ?? Infinity));
    out = fuzzyAny.map((f) => f.p);
  } else if (conPresentacion.length) {
    out = conPresentacion;
  } else {
    out = [];
  }
  out.sort((a, b) => (a.precio ?? Infinity) - (b.precio ?? Infinity));
  for (const p of out) {
    if (p.precio != null && tasa > 0) p.precioBs = Math.round(p.precio * tasa * 100) / 100;
  }
  return out.slice(0, limit);
}

// .tmp-instr/main.ts
(async () => {
  for (const q of ["citrato potasio tab meq", "citrato potasio", "potasio meq"]) {
    const out = await searchProducts("27", q, 25);
    console.log(`>>> q=${JSON.stringify(q)} -> ${out.length}
`);
  }
})();
