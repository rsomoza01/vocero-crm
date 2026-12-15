import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Aviso de atención humana en el panel.
 *
 * Lo que se fija aquí es CUÁNDO NO se avisa, que es donde se rompe en la práctica: el evento
 * `conversation.updated` llega por cualquier cambio (etapa, mensaje nuevo, handoff). Si el
 * panel avisara en todos, el dueño recibiría un pitido cada pocos segundos y lo apagaría —
 * peor que no tener aviso. El servidor solo publica `handoffAt` en un handoff real, y
 * responder desde el teléfono (`manual_reply`) no debe avisar: el humano ya está ahí.
 *
 * Se comprueba lo observable (la notificación que se muestra), no el pitido: el audio se
 * sintetiza con Web Audio y su llamada interna no pasa por el mock del módulo.
 */

// Acepta argumentos: se usa tanto para `showNotification(titulo, opciones)` del service
// worker como para `new Notification(titulo, opciones)`.
const mostrarNotificacion = vi.fn(
  async (_titulo?: string, _opciones?: unknown) => undefined
);

function almacen(): Storage {
  const datos = new Map<string, string>();
  return {
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => void datos.set(k, v),
    removeItem: (k: string) => void datos.delete(k),
    clear: () => datos.clear(),
    key: (i: number) => [...datos.keys()][i] ?? null,
    get length() {
      return datos.size;
    },
  } as Storage;
}

describe("notificarHandoff", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("localStorage", almacen());
    // El entorno de pruebas es `node`: sin `window` el módulo se declara «unsupported» y no
    // avisa nunca. Se simula lo mínimo que consulta (audio + presencia de Notification).
    vi.stubGlobal("window", { AudioContext: undefined, webkitAudioContext: undefined });
    // El constructor también cuenta: si el service worker no está disponible (p. ej. en el
    // entorno de pruebas `navigator` puede ser el real de Node), el módulo cae a la
    // notificación simple y el aviso debe salir igual.
    vi.stubGlobal("Notification", class {
      static permission: NotificationPermission = "granted";
      static requestPermission = async () => "granted" as NotificationPermission;
      constructor(titulo: string, opciones?: unknown) {
        void mostrarNotificacion(titulo, opciones);
      }
    });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        register: async () => ({ showNotification: mostrarNotificacion }),
      },
    });
    mostrarNotificacion.mockClear();
  });

  it("no avisa si el usuario no activó los avisos", async () => {
    const { notificarHandoff } = await import("@/lib/notificaciones");
    await notificarHandoff({
      id: "c1",
      handoffAt: new Date().toISOString(),
      contactName: "Ana",
    });
    expect(mostrarNotificacion).not.toHaveBeenCalled();
  });

  it("no avisa de un evento que no es handoff", async () => {
    const mod = await import("@/lib/notificaciones");
    mod.setAlertasActivas(true);
    await mod.notificarHandoff({ id: "c1", handoffAt: null });
    expect(mostrarNotificacion).not.toHaveBeenCalled();
  });

  it("no avisa cuando el humano respondió desde el teléfono", async () => {
    const mod = await import("@/lib/notificaciones");
    mod.setAlertasActivas(true);
    await mod.notificarHandoff({
      id: "c1",
      handoffAt: new Date().toISOString(),
      handoffReason: "manual_reply",
      contactName: "Ana",
    });
    expect(mostrarNotificacion).not.toHaveBeenCalled();
  });

  it("avisa con el nombre del cliente y el motivo en un handoff real", async () => {
    const mod = await import("@/lib/notificaciones");
    mod.setAlertasActivas(true);
    await mod.notificarHandoff({
      id: "c1",
      handoffAt: new Date().toISOString(),
      handoffReason: "medicamento_no_disponible",
      contactName: "Ana Pérez",
    });
    expect(mostrarNotificacion).toHaveBeenCalledTimes(1);
    const llamada = mostrarNotificacion.mock.calls[0] as unknown as [
      string,
      { body?: string; tag?: string; requireInteraction?: boolean },
    ];
    expect(llamada[0]).toContain("Ana Pérez");
    expect(llamada[1].body).toContain("Medicamento no disponible");
    // El aviso no se cierra solo: si el dueño no está mirando, se queda.
    expect(llamada[1].requireInteraction).toBe(true);
  });
});
