/* sw.js - Activación instantánea (< 1 s) y precarga paralela en lotes de 6
   para los 22 PDF y 3 videos MP4 de /recursos/. */
const VERSION = "v6";
const CACHE = "mi-ruta-gh-" + VERSION;          // debe ser igual al de index.html
const BASE = new URL("./", self.location.href).href;

const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

const PDFS = [
  "R1.pdf", "R2.pdf", "R3.pdf", "R4.pdf", "R5.pdf",
  "R6.pdf", "R7.pdf", "R8.pdf", "R9.pdf", "R10.pdf", "R10_extra.pdf",
  "R11.pdf", "R12.pdf", "R13.pdf", "R14.pdf", "R15.pdf",
  "R16.pdf", "R17.pdf", "R17_extra.pdf", "R18.pdf", "R19.pdf", "R20.pdf"
].map((archivo) => BASE + "recursos/" + archivo);

const VIDEOS = [
  "R11-1.mp4", "R11-2.mp4", "R11-3.mp4"
].map((archivo) => BASE + "recursos/" + archivo);

const RECURSOS = [...PDFS, ...VIDEOS];

// Fase 1: Solo guarda HTML y rutas.json en install para activar en menos de 1 segundo
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(
      INICIO.map(async (u) => {
        const r = await fetch(u, { cache: "reload" });
        if (r.ok) await c.put(u, r);
      })
    );
    await self.skipWaiting();
  })());
});

// Fase 2: Toma control inmediato de la página y descarga PDFs/videos en lotes de 6
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(
      claves
        .filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();

    const c = await caches.open(CACHE);
    const tamLote = 6;
    for (let i = 0; i < RECURSOS.length; i += tamLote) {
      const lote = RECURSOS.slice(i, i + tamLote);
      await Promise.all(
        lote.map(async (u) => {
          if (await c.match(u)) return;
          try {
            const r = await fetch(u);
            if (r.ok) await c.put(u, r);
          } catch (e) {}
        })
      );
    }
  })());
});

async function conRango(req, guardado, esVideo) {
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  const tipo = esVideo ? "video/mp4" : (guardado.headers.get("Content-Type") || "application/octet-stream");
  const blob = await guardado.blob();
  if (!m) {
    return new Response(blob, {
      status: 200,
      headers: { "Content-Type": tipo, "Content-Length": String(blob.size) },
    });
  }
  const total = blob.size;
  const ini = m[1] === "" ? Math.max(total - Number(m[2]), 0) : Number(m[1]);
  const fin = m[1] === "" || m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  return new Response(blob.slice(ini, fin + 1), {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": tipo,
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
  const pathMin = url.pathname.toLowerCase();
  const esPdf = esRecurso && pathMin.endsWith(".pdf");
  const esVideo = esRecurso && pathMin.endsWith(".mp4");
  const esPagina = req.mode === "navigate" && !esRecurso;
  const pidePedazo = req.headers.has("range");

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const clave = esPagina ? BASE : req.url.split("#")[0];
    const guardado = (await cache.match(clave)) || (esPagina ? await cache.match(BASE + "index.html") : undefined);

    if (esRecurso) {
      if (guardado) {
        if (esPdf) {
          const blob = await guardado.blob();
          return new Response(blob, {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Length": String(blob.size),
              "Accept-Ranges": "none",
            },
          });
        }
        if (esVideo || pidePedazo) return conRango(req, guardado, esVideo);
        return guardado;
      }
      try {
        const res = await fetch(req);
        if (res.status === 200 && !pidePedazo) cache.put(clave, res.clone());
        return res;
      } catch (e) { return Response.error(); }
    }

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