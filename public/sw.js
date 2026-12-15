/**
 * Service worker del CRM — SOLO para avisar de una atención humana.
 *
 * No intercepta peticiones ni cachea nada: el CRM no es una PWA offline. Existe porque
 * `registration.showNotification` es la única forma de que el aviso se quede en pantalla
 * (requireInteraction) y de que el clic traiga la ventana al frente. El sonido lo pone la
 * página (`src/lib/notificaciones.ts`, Web Audio) porque un service worker no puede
 * reproducir audio.
 */

self.addEventListener("install", () => {
  // Toma el control sin esperar a que se cierren las pestañas viejas.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const datos = event.data || {};
  if (datos.type !== "notificar") return;
  event.waitUntil(
    self.registration.showNotification(datos.title || "Atención humana", {
      body: datos.body || "Un cliente necesita a una persona.",
      // `tag` agrupa: dos avisos del MISMO cliente se sustituyen en vez de apilarse.
      tag: datos.tag || "vocero-handoff",
      // `renotify` hace que vuelva a sonar/vibrar al sustituir un aviso con el mismo tag.
      renotify: true,
      // El aviso no desaparece solo: si el dueño no está mirando, se queda ahí.
      requireInteraction: true,
      silent: false,
      vibrate: [200, 100, 200],
      data: { url: datos.url || "/inbox" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/inbox";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((ventanas) => {
        // Si el CRM ya está abierto, se enfoca ESA pestaña en vez de abrir otra.
        for (const v of ventanas) {
          if (v.url.includes("/inbox") && "focus" in v) {
            if ("navigate" in v) {
              try {
                v.navigate(url);
              } catch {
                /* navegador sin navegación desde el SW: se enfoca igual */
              }
            }
            return v.focus();
          }
        }
        return self.clients.openWindow(url);
      })
  );
});
