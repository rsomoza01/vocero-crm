import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

/**
 * HANDOFF POR RESPUESTA MANUAL: liberación automática.
 *
 * Cuando el dueño contesta desde la app del teléfono, `ingest` pausa la IA con
 * `handoff_reason = 'manual_reply'`. Antes esa pausa era INDEFINIDA: si el
 * cliente volvía a escribir días después, el mensaje entraba a la bandeja y el
 * agente se quedaba mudo para siempre (providerId 05 llegó a tener 28
 * conversaciones así, y 47 en handoff en total).
 *
 * Ahora, pasado `HANDOFF_MANUAL_TTL_HOURS`, el siguiente mensaje del cliente
 * devuelve la conversación al agente. Los otros motivos (`cliente`,
 * `hostilidad`, `medicamento_no_disponible`, `modelo`, `error`) NO se tocan:
 * esos son decisiones que un humano tiene que revisar.
 */

/** Horas tras las que un handoff por respuesta manual se libera solo. */
export function handoffManualTtlHoras(): number {
  const n = Number(process.env.HANDOFF_MANUAL_TTL_HOURS ?? "");
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_HANDOFF_MANUAL_TTL_HORAS;
}

export const DEFAULT_HANDOFF_MANUAL_TTL_HORAS = 24;

/**
 * Motivos que la IA puede retomar sola pasado el TTL.
 *
 * Por defecto SOLO `manual_reply`: la pausa que provocó el propio dueño al contestar desde el
 * móvil. `cliente` (pidió un humano), `hostilidad`, `medicamento_no_disponible`, `modelo` y
 * `error` son decisiones que alguien tiene que revisar.
 *
 * Se amplía sin desplegar con `HANDOFF_AUTO_RELEASE_REASONS` (por ejemplo
 * `manual_reply,modelo`).
 */
const MOTIVOS_VALIDOS = [
  "cliente",
  "modelo",
  "error",
  "ventana",
  "hostilidad",
  "manual_reply",
  "medicamento_no_disponible",
] as const;

export type MotivoHandoff = (typeof MOTIVOS_VALIDOS)[number];

export function motivosConLiberacionAutomatica(): MotivoHandoff[] {
  const motivos = (process.env.HANDOFF_AUTO_RELEASE_REASONS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m): m is MotivoHandoff =>
      (MOTIVOS_VALIDOS as readonly string[]).includes(m)
    );
  return motivos.length > 0 ? motivos : ["manual_reply"];
}

/** Fecha de corte: un handoff anterior a esto ya expiró. */
export function corteHandoffManual(ahora: Date = new Date()): Date {
  return new Date(ahora.getTime() - handoffManualTtlHoras() * 3600_000);
}

type ConversacionPausada = {
  id: string;
  aiEnabled: boolean;
  handoffAt: Date | null;
  handoffReason: string | null;
};

/**
 * ¿Esta conversación se puede liberar sola? Solo si está pausada por
 * respuesta manual y el handoff ya pasó el TTL.
 */
export function handoffManualExpirado(
  conversation: ConversacionPausada,
  ahora: Date = new Date()
): boolean {
  if (conversation.aiEnabled && !conversation.handoffAt) return false;
  if (!conversation.handoffReason) return false;
  if (
    !(motivosConLiberacionAutomatica() as readonly string[]).includes(
      conversation.handoffReason
    )
  ) {
    return false;
  }
  if (!conversation.handoffAt) return false;
  return conversation.handoffAt.getTime() <= corteHandoffManual(ahora).getTime();
}

/**
 * Libera el handoff si expiró. Devuelve `true` si la conversación quedó
 * reactivada (el llamador ya puede tratarla como si tuviera la IA encendida).
 *
 * El UPDATE va condicionado en SQL para que sea atómico: dos mensajes seguidos
 * del cliente no liberan dos veces ni pisan un handoff nuevo que un humano
 * acabe de crear.
 */
export async function liberarHandoffManualExpirado(
  conversation: ConversacionPausada,
  ahora: Date = new Date()
): Promise<boolean> {
  if (!handoffManualExpirado(conversation, ahora)) return false;

  const db = getDb();
  const liberadas = await db
    .update(schema.conversation)
    .set({
      aiEnabled: true,
      handoffAt: null,
      handoffReason: null,
      updatedAt: ahora,
    })
    .where(
      and(
        eq(schema.conversation.id, conversation.id),
        eq(schema.conversation.handoffReason, "manual_reply"),
        lte(schema.conversation.handoffAt, corteHandoffManual(ahora))
      )
    )
    .returning({ id: schema.conversation.id });

  if (!liberadas.length) return false;

  console.log(
    `[handoff] liberación automática en ${conversation.id}: respuesta manual de hace más de ` +
      `${handoffManualTtlHoras()} h — la IA retoma la conversación`
  );
  return true;
}

/**
 * BARRIDO EN BLOQUE de los handoffs expirados de una organización.
 *
 * La liberación era SOLO perezosa (se evaluaba cuando el cliente volvía a escribir), así que una
 * conversación pausada por respuesta manual y luego en silencio se quedaba marcada «Atención
 * humana» PARA SIEMPRE en la bandeja. Medido en el provider 36 el 2026-12-15: 122 en
 * `manual_reply`, **115 con más de 24 h**, la más vieja de hacía 20 días.
 *
 * Lo llama la bandeja al cargarse: el dueño ve el estado real sin depender de un cron. Es higiene
 * de estado, no un requisito para listar: si falla, se registra y la lista sale igual.
 */
export async function liberarHandoffsExpirados(
  organizationId: string,
  ahora: Date = new Date()
): Promise<number> {
  const motivos = motivosConLiberacionAutomatica();
  try {
    const db = getDb();
    const liberadas = await db
      .update(schema.conversation)
      .set({ aiEnabled: true, handoffAt: null, handoffReason: null, updatedAt: ahora })
      .where(
        and(
          eq(schema.conversation.organizationId, organizationId),
          inArray(schema.conversation.handoffReason, motivos),
          lte(schema.conversation.handoffAt, corteHandoffManual(ahora))
        )
      )
      .returning({ id: schema.conversation.id });
    if (liberadas.length) {
      console.log(
        `[handoff] barrido: ${liberadas.length} conversación(es) de ${organizationId} ` +
          `devueltas a la IA (>${handoffManualTtlHoras()} h en ${motivos.join("/")})`
      );
    }
    return liberadas.length;
  } catch (exc) {
    console.error(
      `[handoff] barrido falló para ${organizationId}: ${String(exc).slice(0, 200)}`
    );
    return 0;
  }
}
