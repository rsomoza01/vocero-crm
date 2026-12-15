import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { isWindowOpen, windowRemainingMs } from "@/server/inbox/window";
import { liberarHandoffsExpirados } from "@/server/inbox/handoff";

export type ConversationDto = {
  id: string;
  contact: { id: string; name: string; phone: string | null };
  stageName: string | null;
  aiEnabled: boolean;
  handoffAt: string | null;
  handoffReason: string | null;
  lastInboundAt: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  windowOpen: boolean;
  windowRemainingMs: number;
  preview: string | null;
};

export async function listConversations(
  organizationId: string,
  since?: Date
): Promise<ConversationDto[]> {
  // BARRIDO DE HANDOFFS EXPIRADOS antes de listar.
  //
  // La liberación automática era perezosa (solo al volver a escribir el cliente), así que una
  // conversación pausada por respuesta manual y luego en silencio seguía saliendo como
  // «Atención humana» para siempre — en el provider 36 había 115 así, la más vieja de 20 días.
  // Con el barrido, lo que el dueño ve es el estado real.
  await liberarHandoffsExpirados(organizationId);
  const db = getDb();
  // Preview legible. Antes era `coalesce(m.text, m.type)`: cuando el mensaje no
  // tenía texto (una FOTO sin leyenda, o un eco de imagen previo al fix) la lista
  // mostraba la palabra literal "text" — el usuario veía "text" donde debía haber
  // "📷 Foto". Ahora se nombra el TIPO con una etiqueta humana.
  const previewSql = sql<string | null>`(
    select coalesce(
      nullif(m.text, ''),
      case
        when m.media_asset_id is not null then
          case (select a.kind from media_asset a where a.id = m.media_asset_id)
            when 'image' then '📷 Foto'
            when 'audio' then '🎤 Audio'
            when 'video' then '🎥 Vídeo'
            when 'document' then '📄 Documento'
            when 'sticker' then 'Sticker'
            when 'location' then '📍 Ubicación'
            when 'contacts' then '👤 Contacto'
            else m.type
          end
        when m.type = 'image' then '📷 Foto'
        when m.type = 'audio' then '🎤 Audio'
        when m.type = 'video' then '🎥 Vídeo'
        when m.type = 'document' then '📄 Documento'
        when m.type = 'text' then '(mensaje sin texto)'
        else m.type
      end
    )
    from message m
    where m.conversation_id = ${schema.conversation.id}
    order by m.created_at desc
    limit 1
  )`;
  const stageSql = sql<string | null>`(
    select s.name from lead l
    join pipeline_stage s on s.id = l.stage_id
    where l.contact_id = ${schema.contact.id}
    limit 1
  )`;

  const rows = await db
    .select({
      conversation: schema.conversation,
      contact: schema.contact,
      preview: previewSql,
      stageName: stageSql,
    })
    .from(schema.conversation)
    .innerJoin(
      schema.contact,
      eq(schema.conversation.contactId, schema.contact.id)
    )
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.isTest, false),
        // Ocultar de la bandeja los contactos sin teléfono (LID/bsuid de
        // privacidad de WhatsApp Business). Son personas reales que escribieron
        // pero Evolution no mandó su número; cuando vuelvan a escribir y el
        // número real llegue en SenderAlt, el contacto se fusiona (phone se
        // rellena) y reaparece automáticamente.
        isNotNull(schema.contact.phone),
        since ? gt(schema.conversation.updatedAt, since) : undefined
      )
    )
    .orderBy(desc(sql`coalesce(${schema.conversation.lastMessageAt}, ${schema.conversation.createdAt})`));

  return rows.map((r) =>
    serializeConversation(r.conversation, r.contact, r.preview, r.stageName)
  );
}

export async function getConversation(
  organizationId: string,
  conversationId: string
) {
  const db = getDb();
  const rows = await db
    .select({ conversation: schema.conversation, contact: schema.contact })
    .from(schema.conversation)
    .innerJoin(
      schema.contact,
      eq(schema.conversation.contactId, schema.contact.id)
    )
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listMessages(
  organizationId: string,
  conversationId: string,
  since?: Date
) {
  const db = getDb();
  return db
    .select({ message: schema.message, media: schema.mediaAsset })
    .from(schema.message)
    .leftJoin(
      schema.mediaAsset,
      eq(schema.message.mediaAssetId, schema.mediaAsset.id)
    )
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        eq(schema.message.conversationId, conversationId),
        since ? gt(schema.message.createdAt, since) : undefined
      )
    )
    .orderBy(schema.message.createdAt);
}

export function serializeConversation(
  c: typeof schema.conversation.$inferSelect,
  contact: typeof schema.contact.$inferSelect,
  preview: string | null = null,
  stageName: string | null = null
): ConversationDto {
  return {
    id: c.id,
    contact: { id: contact.id, name: contact.name, phone: contact.phone },
    stageName,
    aiEnabled: c.aiEnabled,
    handoffAt: c.handoffAt?.toISOString() ?? null,
    handoffReason: c.handoffReason,
    lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    unreadCount: c.unreadCount,
    windowOpen: isWindowOpen(c.lastInboundAt),
    windowRemainingMs: windowRemainingMs(c.lastInboundAt),
    preview,
  };
}

export async function updateConversation(
  organizationId: string,
  conversationId: string,
  patch: { aiEnabled?: boolean; reactivate?: boolean; markRead?: boolean }
) {
  const db = getDb();
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.aiEnabled !== undefined) set.aiEnabled = patch.aiEnabled;
  if (patch.reactivate) {
    set.handoffAt = null;
    set.handoffReason = null;
    set.aiEnabled = patch.aiEnabled ?? true;
  }
  if (patch.markRead) set.unreadCount = 0;

  const updated = await db
    .update(schema.conversation)
    .set(set)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, conversationId)
      )
    )
    .returning();
  return updated[0] ?? null;
}
