/**
 * Borra los documentos FANTASMA creados por escribir con el id percent-codificado.
 *
 * Causa: `documents.list` de Firestore devuelve `name` con el id YA codificado
 * (`05_BATA%20DE%20CIRUJANO`, `05_%2A658`). Al volver a codificarlo se escribió en un
 * documento DISTINTO (`05_BATA%2520DE%20CIRUJANO`), creando copias sin `ProductTitle`.
 *
 * Criterio de borrado (doble comprobación, no borra nada con datos de catálogo):
 *   · el id contiene «%», Y
 *   · el documento no tiene `ProductTitle`.
 *
 * Uso: node limpia_fantasmas.mjs           (solo informa)
 *      node limpia_fantasmas.mjs --borrar  (borra)
 */
import { execSync } from "node:child_process";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const BORRAR = process.argv.includes("--borrar");
const raw = execSync(
  "export PATH=$HOME/.railway/bin:$PATH; railway variables --service 8a2c5be2-def6-4bbd-9830-1cfe0a7ae19c --project 16ee3030-4878-4adc-a918-b3bfe26ef8bf -e production --json",
  { encoding: "utf8", shell: "/bin/zsh" },
);
const env = JSON.parse(raw);
initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore();

for (const col of ["products-providers", "products-providersOriginal"]) {
  const ref = db.collection(col);
  const fantasmas = [];
  let ultimo = null;
  for (;;) {
    let q = ref.orderBy("__name__").limit(3000);
    if (ultimo) q = q.startAfter(ultimo);
    const s = await q.get();
    if (s.empty) break;
    for (const d of s.docs) {
      if (!d.id.includes("%")) continue;
      const f = d.data();
      if (f.ProductTitle) continue; // tiene datos de catálogo: NO es fantasma
      fantasmas.push({ id: d.id, ai: f.ActiveIngredient ?? null });
    }
    ultimo = s.docs[s.docs.length - 1];
    if (s.size < 3000) break;
  }
  console.log(`\n═══ ${col}: ${fantasmas.length} fantasma(s)`);
  // SEGURIDAD: solo se borra si el documento REAL (id decodificado) existe. Un id con «%»
  // podría ser legítimo y este script no puede ser el que se lleve el único ejemplar.
  const borrables = [];
  const huerfanos = [];
  for (const f of fantasmas) {
    const real = decodeURIComponent(f.id);
    const d = await ref.doc(real).get();
    if (d.exists) borrables.push(f);
    else huerfanos.push(f.id);
  }
  console.log(`   con documento real detrás: ${borrables.length}`);
  if (huerfanos.length) {
    console.log(`   SIN documento real (NO se borran): ${huerfanos.length}`);
    for (const h of huerfanos.slice(0, 10)) console.log(`      ? ${h}`);
  }
  for (const f of borrables.slice(0, 12)) console.log(`   · ${f.id}`);
  if (!BORRAR) continue;
  let borrados = 0;
  for (const f of borrables) {
    await ref.doc(f.id).delete();
    borrados += 1;
  }
  console.log(`   → borrados ${borrados}`);
}
if (!BORRAR) console.log("\n  (informe; añade --borrar para eliminarlos)");
