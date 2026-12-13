import { asc, count, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";

/** Etapas sembradas del pipeline (US2). */
const SEED_STAGES: { name: string; kind: "open" | "won" | "lost" }[] = [
  { name: "Nuevo", kind: "open" },
  { name: "En conversación", kind: "open" },
  { name: "Interesado", kind: "open" },
  { name: "Cliente", kind: "won" },
  { name: "Perdido", kind: "lost" },
];

/**
 * Primer registro de la instancia: crea la organización, deja al usuario como
 * propietario y siembra pipeline + perfil del agente.
 *
 * Solo actúa si NO existe ninguna organización (las cuentas de equipo las crea
 * el propietario y reciben su membresía explícita). Un advisory lock evita que
 * dos registros simultáneos en instancia vacía creen dos organizaciones.
 */
export async function onUserCreated(userId: string, userName: string) {
  const db = getDb();
  await db.transaction(async (tx) => {
    // Lock transaccional de "primer arranque" (clave arbitraria fija):
    // dos registros simultáneos en instancia vacía → solo uno crea la org.
    await tx.execute(sql`select pg_advisory_xact_lock(874201)`);
    const [orgs] = await tx
      .select({ n: count() })
      .from(schema.organization);
    if ((orgs?.n ?? 0) > 0) return;

    const orgId = newId("organization");
    await tx.insert(schema.organization).values({
      id: orgId,
      name: userName ? `Negocio de ${userName}` : "Mi negocio",
      slug: "principal",
    });
    await tx.insert(schema.member).values({
      id: newId("member"),
      organizationId: orgId,
      userId,
      role: "owner",
    });
    await tx.insert(schema.pipelineStage).values(
      SEED_STAGES.map((s, i) => ({
        id: newId("stage"),
        organizationId: orgId,
        name: s.name,
        position: i,
        kind: s.kind,
      }))
    );
    await tx.insert(schema.agentProfile).values({
      id: newId("agentProfile"),
      organizationId: orgId,
    });
  });
}

/** Organización activa de un usuario (su primera membresía). */
export async function resolveActiveOrganizationId(
  userId: string
): Promise<string | null> {
  return (await resolveMembership(userId))?.organizationId ?? null;
}

/**
 * Organización activa del usuario.
 *
 * DOS PROBLEMAS QUE ESTO ARREGLA:
 *
 * 1. `limit(1)` SIN `orderBy`: con dos membresías (un mismo usuario en dos farmacias) la
 *    organización activa era la fila que Postgres devolviera primero — el tenant cambiaba solo
 *    entre peticiones. Ahora se ordena por `createdAt`: la primera membresía es la activa.
 * 2. La sesión guarda `activeOrganizationId` al autenticarse y NADIE lo leía. Si el usuario
 *    tiene membresía en esa organización, manda la sesión.
 *
 * OJO — esto NO hace que dos pestañas del mismo navegador puedan estar en farmacias distintas:
 * la cookie de sesión es una sola por perfil y las dos pestañas la comparten. Para eso hay que
 * llevar el tenant en la URL (`/o/[orgSlug]/…`); aquí solo se elimina el «a veces sí, a veces no».
 */
export async function resolveMembership(
  userId: string,
  activeOrganizationId?: string | null
): Promise<{ organizationId: string; role: string } | null> {
  const db = getDb();
  const rows = await db
    .select({
      organizationId: schema.member.organizationId,
      role: schema.member.role,
    })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt))
    .limit(10);
  if (rows.length === 0) return null;
  if (activeOrganizationId) {
    const activa = rows.find((r) => r.organizationId === activeOrganizationId);
    if (activa) return activa;
  }
  return rows[0] ?? null;
}
