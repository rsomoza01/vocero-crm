/**
 * AVISO SONORO DE ATENCIÓN HUMANA EN EL PANEL.
 *
 * Por qué existe: el CRM ya marca la conversación («Atención humana» en la lista) y emite
 * `conversation.updated` por SSE, pero si el dueño no está mirando la bandeja no se entera.
 * No hay push, ni correo, ni forma de hacer sonar un teléfono por WhatsApp (Evolution GO
 * solo puede RECHAZAR llamadas). Esto cierra ese hueco con lo que ya hay en el navegador:
 * `Notification` + Web Audio, sin proveedor externo.
 *
 * Reglas de diseño:
 *  · Solo se avisa si el usuario lo ACTIVÓ (no se piden permisos por sorpresa).
 *  · El sonido es sintetizado (Web Audio): no hay que versionar un mp3 ni precargarlo.
 *  · Los navegadores exigen un gesto del usuario para reproducir audio: se desbloquea con
 *    el primer clic/tecla y no se vuelve a pedir.
 *  · Si no hay permiso de notificaciones, el sonido y el título de la pestaña siguen
 *    funcionando.
 */

const CLAVE_ACTIVAS = "vocero:alertas-handoff";

export type HandoffAviso = {
  id?: string | null;
  handoffAt?: string | null;
  handoffReason?: string | null;
  contactName?: string | null;
};

const MOTIVOS: Record<string, string> = {
  cliente: "El cliente pidió un humano",
  modelo: "El agente decidió escalar",
  error: "Error del proveedor de IA",
  ventana: "Ventana de 24 h cerrada",
  hostilidad: "Cliente molesto o acusación de fraude",
  medicamento_no_disponible: "Medicamento no disponible",
  manual_reply: "Respondiste desde el teléfono — IA en pausa",
};

export function alertasActivas(): boolean {
  try {
    return localStorage.getItem(CLAVE_ACTIVAS) === "1";
  } catch {
    return false;
  }
}

export function setAlertasActivas(activas: boolean): void {
  try {
    localStorage.setItem(CLAVE_ACTIVAS, activas ? "1" : "0");
  } catch {
    // Modo privado sin localStorage: el aviso funciona solo en esta pestaña.
  }
}

export function permisoNotificaciones(): NotificationPermission | "unsupported" {
  // Se consulta el GLOBAL, no `window`: en un entorno sin `window` (SSR, pruebas) el global
  // sigue siendo la fuente de verdad y `"Notification" in window` daba «unsupported» aunque
  // la API existiera.
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

let registroSw: ServiceWorkerRegistration | null = null;
let registrando: Promise<ServiceWorkerRegistration | null> | null = null;

export function registrarServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.resolve(null);
  }
  if (registroSw) return Promise.resolve(registroSw);
  if (registrando) return registrando;
  registrando = navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then(async (reg) => {
      registroSw = reg;
      return reg;
    })
    .catch(() => null)
    .finally(() => {
      registrando = null;
    });
  return registrando;
}

/** Pide el permiso del navegador. Debe llamarse desde un clic (los navegadores lo exigen). */
export async function pedirPermiso(): Promise<boolean> {
  if (permisoNotificaciones() === "unsupported") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

let audio: AudioContext | null = null;

/** Desbloquea el audio con el primer gesto: sin esto, `sonarAlerta` no suena. */
export function desbloquearAudio(): void {
  if (typeof window === "undefined") return;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  if (!audio) {
    try {
      audio = new Ctor();
    } catch {
      audio = null;
      return;
    }
  }
  if (audio.state === "suspended") void audio.resume();
}

/** Dos tonos cortos y agudos: se distinguen del sonido de un mensaje normal. */
export function sonarAlerta(): void {
  desbloquearAudio();
  if (!audio) return;
  const ahora = audio.currentTime;
  const tonos = [
    { f: 880, t: 0 },
    { f: 1180, t: 0.22 },
    { f: 880, t: 0.44 },
  ];
  for (const { f, t } of tonos) {
    const osc = audio.createOscillator();
    const gan = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = f;
    // Envolvente suave: un tono cuadrado constante resulta desagradable y satura.
    gan.gain.setValueAtTime(0.0001, ahora + t);
    gan.gain.exponentialRampToValueAtTime(0.25, ahora + t + 0.02);
    gan.gain.exponentialRampToValueAtTime(0.0001, ahora + t + 0.18);
    osc.connect(gan);
    gan.connect(audio.destination);
    osc.start(ahora + t);
    osc.stop(ahora + t + 0.2);
  }
}

let tituloOriginal: string | null = null;
let parpadeo: ReturnType<typeof setInterval> | null = null;

/** «(1) Vocero CRM» mientras haya algo sin mirar. */
export function marcarTitulo(): void {
  if (typeof document === "undefined") return;
  if (tituloOriginal === null) tituloOriginal = document.title;
  if (parpadeo) return;
  let visible = true;
  parpadeo = setInterval(() => {
    document.title = visible ? "🔔 Atención humana" : tituloOriginal ?? "Vocero CRM";
    visible = !visible;
  }, 1200);
}

export function limpiarTitulo(): void {
  if (typeof document === "undefined") return;
  if (parpadeo) {
    clearInterval(parpadeo);
    parpadeo = null;
  }
  if (tituloOriginal !== null) {
    document.title = tituloOriginal;
    tituloOriginal = null;
  }
}

/**
 * Avisa de que una conversación pasó a atención humana.
 *
 * Se llama desde los manejadores de `conversation.updated` del SSE. Si el evento no trae
 * `handoffAt`, no hay nada que avisar (la mayoría de eventos son cambios de etapa, mensajes
 * nuevos, etc.).
 */
export async function notificarHandoff(conversacion: unknown): Promise<void> {
  if (!alertasActivas()) return;
  const c = (conversacion ?? {}) as HandoffAviso;
  if (!c.handoffAt) return;
  // Responder desde el teléfono no necesita aviso: el humano ya está ahí.
  if (c.handoffReason === "manual_reply") return;

  const nombre = (c.contactName || "").trim() || "Un cliente";
  const motivo = MOTIVOS[c.handoffReason ?? ""] ?? "Necesita a una persona";
  sonarAlerta();
  marcarTitulo();

  const titulo = `🔔 ${nombre} pide atención humana`;
  const cuerpo = motivo;

  const reg = await registrarServiceWorker();
  if (reg && permisoNotificaciones() === "granted") {
    try {
      // `renotify` existe en la práctica en los navegadores pero falta en el tipo
      // NotificationOptions de TS: se pasa con un cast acotado.
      const opciones = {
        body: cuerpo,
        tag: `handoff:${c.id ?? nombre}`,
        renotify: true,
        requireInteraction: true,
        data: { url: c.id ? `/inbox?c=${c.id}` : "/inbox" },
      } as NotificationOptions & { renotify?: boolean };
      await reg.showNotification(titulo, opciones);
      return;
    } catch {
      // Si el SW no puede mostrarla, se cae a la notificación simple.
    }
  }
  if (permisoNotificaciones() === "granted") {
    try {
      new Notification(titulo, { body: cuerpo, tag: `handoff:${c.id ?? nombre}` });
    } catch {
      // Nada más que hacer: al menos sonó y el título parpadea.
    }
  }
}
