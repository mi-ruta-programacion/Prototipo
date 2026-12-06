/* sw.js - Guarda en el navegador la página y los archivos que el estudiante pide,
   para que "Mi Ruta de Programación" abra rápido y también sin internet.
   - Página y rutas.json: se muestran al instante desde lo guardado y se actualizan en segundo plano.
   - Archivos de /recursos/ (PDF y videos): se usan desde lo guardado si ya están.
   Si cambias los PDF después de publicar, cambia el número de VERSION (por ejemplo v3)
   y el mismo número en index.html. No se descarga nada pesado al activarse: así la página nunca se queda esperando. */
const VERSION = "v2";
const CACHE = "mi-ruta-gh-" + VERSION;          // debe ser igual al de index.html
const BASE = new URL("./", self.location.href).href;
const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(INICIO.map((u) => fetch(u, { cache: "reload" }).then((r) => r.ok && c.put(u, r)).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Los videos se piden "por pedazos" (Range): se arma el pedazo desde el archivo guardado
async function conRango(req, guardado) {
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (!m) return guardado;
  const blob = await guardado.blob();
  const total = blob.size;
  const ini = m[1] === "" ? Math.max(total - Number(m[2]), 0) : Number(m[1]);
  const fin = m[1] === "" || m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  return new Response(blob.slice(ini, fin + 1), {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": guardado.headers.get("Content-Type") || "application/octet-stream",
      "Content-Range": "bytes " + ini + "-" + fin + "/" + total,
      "Content-Length": String(fin - ini + 1),
    },
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || !req.url.startsWith(BASE)) return;

  const esRecurso = req.url.startsWith(BASE + "recursos/");
  // Solo la página de inicio se trata como "página"; abrir un PDF o un video en otra pestaña
  // también es una navegación, pero debe devolver ese archivo y no la página de inicio.
  const esPagina = req.mode === "navigate" && !esRecurso;
  const pidePedazo = req.headers.has("range");

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const clave = esPagina ? BASE : req.url.split("#")[0];
    const guardado = (await cache.match(clave)) || (esPagina ? await cache.match(BASE + "index.html") : undefined);

    // Recursos (PDF, videos): si ya están guardados se usan; si no, se piden a la red
    if (esRecurso) {
      if (guardado) return pidePedazo ? conRango(req, guardado) : guardado;
      try {
        const res = await fetch(req);
        // Solo se guardan solos los archivos livianos; los pesados (videos) los guarda el botón de la página
        const tam = Number(res.headers.get("content-length") || 0);
        if (res.status === 200 && !pidePedazo && tam <= 20 * 1024 * 1024) cache.put(clave, res.clone());
        return res;
      } catch (e) {
        // Sin internet y el archivo no se había guardado: mensaje claro en vez de error del navegador
        if (req.mode !== "navigate") return Response.error();
        return new Response(
          '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<title>Archivo no guardado</title><body style="font-family:system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.2rem;line-height:1.6;color:#242730">' +
          '<h1 style="font-size:1.4rem">Este archivo todavía no se guardó en este dispositivo</h1>' +
          '<p>Para abrirlo sin internet, conéctate una vez, abre tu ruta en Mi Ruta de Programación y espera el mensaje <b>«Listo»</b>.</p>' +
          '<p><a href="' + BASE + '#/ruta" style="color:#564375;font-weight:600">Volver a Mi ruta</a></p></body></html>',
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
    }

    // Página y rutas.json: primero lo guardado (rápido) y se actualiza en segundo plano
    const actualizar = fetch(req).then((res) => {
      if (res.status === 200) cache.put(clave, res.clone());
      return res;
    });
    if (guardado) {
      event.waitUntil(actualizar.catch(() => {}));
      return guardado;
    }
    try { return await actualizar; } catch (e) { return Response.error(); }
  })());
});