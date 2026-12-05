/* sw.js - Guarda en el navegador la página y los archivos que el estudiante pide,
   para que "Mi Ruta de Programación" abra rápido y también sin internet.
   - Página y rutas.json: se muestran al instante desde lo guardado y se actualizan en segundo plano.
   - Archivos de /recursos/ (PDF y videos): se usan desde lo guardado si ya están.
   Si cambias los PDF después de publicar, cambia el número de VERSION (por ejemplo v2). */
const VERSION = "v1";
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
        if (res.status === 200 && !pidePedazo) cache.put(clave, res.clone());
        return res;
      } catch (e) { return Response.error(); }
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
