"use client";

/**
 * Interruptor de AVISOS DE ATENCIÓN HUMANA.
 *
 * Los navegadores no dejan pedir permiso de notificaciones sin un gesto del usuario, así
 * que el aviso no puede venir activado por defecto: este botón es el gesto. Al encenderlo
 * se pide el permiso, se registra el service worker y se desbloquea el audio.
 */

import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import {
  alertasActivas,
  desbloquearAudio,
  pedirPermiso,
  permisoNotificaciones,
  registrarServiceWorker,
  setAlertasActivas,
  sonarAlerta,
} from "@/lib/notificaciones";

export function AlertasToggle() {
  const [activas, setActivas] = useState(false);
  const [montado, setMontado] = useState(false);

  useEffect(() => {
    setActivas(alertasActivas());
    setMontado(true);
    // El audio solo se puede desbloquear tras un gesto: se aprovecha cualquiera.
    const desbloquear = () => desbloquearAudio();
    window.addEventListener("pointerdown", desbloquear, { once: true });
    window.addEventListener("keydown", desbloquear, { once: true });
    if (alertasActivas()) void registrarServiceWorker();
    return () => {
      window.removeEventListener("pointerdown", desbloquear);
      window.removeEventListener("keydown", desbloquear);
    };
  }, []);

  async function alternar() {
    if (activas) {
      setAlertasActivas(false);
      setActivas(false);
      return;
    }
    await registrarServiceWorker();
    const permitido = await pedirPermiso();
    desbloquearAudio();
    setAlertasActivas(true);
    setActivas(true);
    if (permitido) sonarAlerta(); // confirmación audible de que funciona
  }

  if (!montado) return null;
  const sinSoporte = permisoNotificaciones() === "unsupported";
  const titulo = activas
    ? "Avisos de atención humana: activados (clic para silenciar)"
    : sinSoporte
      ? "Avisos de atención humana: el navegador no soporta notificaciones; usará sonido y el título de la pestaña"
      : "Avisar con sonido cuando un cliente pida atención humana";

  return (
    <button
      type="button"
      onClick={() => void alternar()}
      aria-pressed={activas}
      aria-label={titulo}
      title={titulo}
      className={
        activas
          ? "shrink-0 rounded-md border border-brand bg-brand-soft p-1.5 text-brand-text"
          : "shrink-0 rounded-md border p-1.5 text-text-3 hover:bg-accent hover:text-foreground"
      }
    >
      {activas ? (
        <Bell className="h-4 w-4" strokeWidth={1.8} />
      ) : (
        <BellOff className="h-4 w-4" strokeWidth={1.8} />
      )}
    </button>
  );
}
