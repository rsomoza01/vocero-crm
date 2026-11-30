import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { graphRequest } from "@/lib/meta/client";
import { requireBotKey, resolveOrgFromConversation } from "@/server/bot/auth";
import { getCredentialsByOrg } from "@/server/whatsapp/credentials";
import {
	clearEvolutionReconnectRequired,
	getEvolutionCredentialsByOrg,
} from "@/server/whatsapp/evolution-credentials";
import { evolutionRecipient, isEvolutionInstanceLoggedIn } from "@/server/whatsapp/evolution";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
	conversationId: z.string().min(1),
	// Estado opcional del indicador: "composing" (default) o "paused".
	// Nea lo usa para apagar explícitamente los puntitos justo cuando entrega
	// la respuesta final.
	state: z
		.enum(["composing", "recording", "paused"])
		.optional()
		.default("composing"),
});

/**
 * Indicador "escribiendo…" (los 3 puntitos de WhatsApp) + marcar leído el
 * último inbound.
 * POST /api/bot/typing {conversationId}
 *
 * Best-effort por contrato: al bot JAMÁS le vale reintentar esto — si el
 * canal falla se responde 200 {ok:false} y la conversación sigue. El
 * indicador dura hasta ~25 s o hasta que llegue la respuesta real.
 *
 * Multi-canal:
 * - Evolution GO (canal real): POST /chat/sendPresence con composing=true al
 *   número del contacto, usando el token multi-tenant de la org.
 * - Meta Cloud API: status read + typing_indicator (canal Meta).
 */
export async function POST(req: Request) {
	const denied = requireBotKey(req);
	if (denied) return denied;

	const body = await parseBody(req, bodySchema);
	if (!body.ok) return body.response;

	// MULTI-TENANT: la org se resuelve del conversationId de la conversación.
	const organizationId = await resolveOrgFromConversation(
		body.data.conversationId,
	);
	if (!organizationId) {
		return apiError(409, "no_org", "La conversación no tiene organización");
	}

	const db = getDb();
	const convs = await db
		.select()
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.organizationId, organizationId),
				eq(schema.conversation.id, body.data.conversationId),
			),
		)
		.limit(1);
	const conv = convs[0];
	if (!conv) return apiError(404, "not_found", "Conversación no encontrada");
	if (conv.isTest) {
		// Sandbox: jamás toca la API real (guardrail del Laboratorio).
		return Response.json({ ok: false, reason: "sandbox" });
	}
	if (!conv.aiEnabled || conv.handoffAt) {
		// Handoff/IA pausada: un humano atiende — "escribiendo…" aquí sería
		// mentirle al cliente. Se omite sin tocar el canal.
		return Response.json({ ok: false, reason: "ai_paused" });
	}

	// Resolver el número del destinatario (teléfono o identidad de WhatsApp).
	const ctRows = await db
		.select()
		.from(schema.contact)
		.where(eq(schema.contact.id, conv.contactId))
		.limit(1);
	const contact = ctRows[0];
	// wa_user_id PRIMERO: es el identificador del HILO (LID o teléfono). WhatsApp migró a LID
	// (`245547592110251`) y `POST /message/presence` acepta CUALQUIER número con 200 —no
	// valida—, así que mandarlo al teléfono devuelve "success" y el cliente no ve los puntitos.
	const recipient = contact?.waUserId || contact?.phone;
	if (!recipient) {
		return Response.json({ ok: false, reason: "no_recipient" });
	}

	const channel = getEnv().CHANNEL_PROVIDER;

	// ---- Canal Evolution GO: /message/presence (composing) ------------------
	if (channel === "evolution") {
		const creds = await getEvolutionCredentialsByOrg(organizationId);
		const base = getEnv().EVOLUTION_BASE_URL?.replace(/\/$/, "");
		if (!creds?.instanceToken || !base) {
			return apiError(409, "no_connection", "WhatsApp no está conectado");
		}
		// Instancia marcada como «reconectar»: no se llama a Evolution. Sin esto
		// cada turno dejaba un 401 «not authorized» en el log (el indicador de
		// «escribiendo…» no puede funcionar con un token inválido).
		//
		// PERO la marca se ponía con el primer 401 y no la quitaba nadie: una instancia
		// que volvió a estar en línea seguía marcada para siempre y los puntitos no
		// aparecían aunque los mensajes salieran bien (Farmacia VIP, 2026-11-30:
		// Evolution decía Connected/LoggedIn y el CRM nunca lo llamaba). Antes de
		// negar el indicador se pregunta a Evolution; si la sesión está viva, se limpia
		// la marca y se sigue.
		if (creds.status === "reconnect_required") {
			if (!(await isEvolutionInstanceLoggedIn(creds.instanceToken))) {
				return Response.json({ ok: false, reason: "reconnect_required" });
			}
			console.warn(
				`[bot/typing] la instancia ${creds.instanceName} está viva pero la credencial seguía en reconnect_required — la paso a connected`,
			);
			await clearEvolutionReconnectRequired(organizationId);
		}
		try {
			// Este fork de Evolution (evolution-foundation/evolution-go) expone la
			// presencia en POST /message/presence con {number, state, delay} — NO en
			// /chat/sendPresence (404). El `delay` (ms) mantiene el indicador
			// "composing" vivo con re-envíos internos y luego manda "paused".
			// El chatstate es un nodo RAW: WhatsApp lo descarta EN SILENCIO si el JID no es
			// exactamente el del hilo. Evolution convierte un número suelto en
			// «<num>@s.whatsapp.net» (utils.CreateJID), así que un LID sin sufijo se
			// transforma en un JID de teléfono que no existe — devuelve 200 y no pasa nada.
			// Por eso se mandan los JID explícitos: el LID del hilo y, por si el chat sigue
			// viviendo en el número, también el teléfono.
			const targets: string[] = [];
			if (contact?.waUserId) targets.push(`${contact.waUserId}@lid`);
			if (contact?.phone) {
				targets.push(`${evolutionRecipient(contact.phone)}@s.whatsapp.net`);
			}

			let enviados = 0;
			for (const target of targets) {
				try {
					const res = await fetch(`${base}/message/presence`, {
						method: "POST",
						headers: {
							apikey: creds.instanceToken,
							"Content-Type": "application/json",
						},
						body: JSON.stringify({
							number: target,
							state: body.data.state,
							isAudio: false,
							// delay=0 siempre: con delay>0 Evolution deja un goroutine que
							// re-aviva los puntitos DESPUÉS de la respuesta. El refresco lo
							// hace el heartbeat de Nea.
							delay: 0,
						}),
						signal: AbortSignal.timeout(15000),
					});
					if (res.ok) {
						enviados += 1;
					} else {
						const detalle = await res.text().catch(() => "");
						console.warn(
							`[bot/typing] ${body.data.state} → Evolution ${res.status} (${detalle.slice(0, 80)}) jid=…${target.slice(-8)}`,
						);
					}
				} catch {
					console.warn(
						`[bot/typing] ${body.data.state} → red caída jid=…${target.slice(-8)}`,
					);
				}
			}
			if (enviados === 0) {
				return Response.json({ ok: false, reason: "evolution_error" });
			}
			return Response.json({
				ok: true,
				via: contact?.waUserId ? "lid+phone" : "phone",
			});
		} catch {
			return Response.json({ ok: false, reason: "evolution_error" });
		}
	}

	// ---- Canal Meta Cloud API: read + typing_indicator ----------------------
	const msgs = await db
		.select({ waMessageId: schema.message.waMessageId })
		.from(schema.message)
		.where(
			and(
				eq(schema.message.organizationId, organizationId),
				eq(schema.message.conversationId, conv.id),
				eq(schema.message.direction, "in"),
				isNotNull(schema.message.waMessageId),
			),
		)
		.orderBy(desc(schema.message.createdAt))
		.limit(1);
	const wamid = msgs[0]?.waMessageId;
	if (!wamid) return Response.json({ ok: false, reason: "no_inbound" });

	const creds = await getCredentialsByOrg(organizationId);
	if (!creds) {
		return apiError(409, "no_connection", "WhatsApp no está conectado");
	}

	try {
		await graphRequest(`${creds.phoneNumberId}/messages`, {
			method: "POST",
			token: creds.token,
			body: {
				messaging_product: "whatsapp",
				status: "read",
				message_id: wamid,
				typing_indicator: { type: "text" },
			},
		});
		return Response.json({ ok: true });
	} catch {
		return Response.json({ ok: false, reason: "meta_error" });
	}
}
