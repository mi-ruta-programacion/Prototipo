/* sw.js - Instalación en < 1 s, prioridad total al abrir PDF (AbortController)
   y guardado en segundo plano de uno en uno sin saturar la red. */
const VERSION = "v9";
const CACHE = "mi-ruta-gh-" + VERSION;          // debe ser igual al de index.html
const BASE = new URL("./", self.location.href).href;

const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

const PDFS = [
  "R1.pdf", "R2.pdf", "R3.pdf", "R4.pdf", "R5.pdf",
  "R6.pdf", "R7.pdf", "R8.pdf", "R9.pdf", "R10.pdf", "R10_extra.pdf",
  "R11.pdf", "R12.pdf", "R13.pdf", "R14.pdf", "R15.pdf",
  "R16.pdf", "R17.pdf", "R17_extra.pdf", "R18.pdf", "R19.pdf", "R20.pdf"
].map((archivo) => BASE + "recursos/" + archivo);

let descargasUsuario = 0;
let controladorPrecarga = null;

const esperarTurnoUsuario = () => new Promise((resolve) => {
  const revisar = () => {
    if (descargasUsuario === 0) setTimeout(resolve, 1200);
    else setTimeout(revisar, 200);
  };
  revisar();
});

async function precargarPDFs() {
  const c = await caches.open(CACHE);
  let i = 0;
  while (i < PDFS.length) {
    const u = PDFS[i];
    if (await c.match(u)) { i++; continue; }
    await esperarTurnoUsuario();
    controladorPrecarga = new AbortController();
    try {
      const r = await fetch(u, { signal: controladorPrecarga.signal });
      if (r.ok) await c.put(u, r);
      i++;
    } catch (e) {
      if (e && e.name === "AbortError") continue;
      i++;
    } finally {
      controladorPrecarga = null;
    }
  }
}

// Fase 1: Solo guarda index.html y rutas.json (~16 KB) -> instala en < 1 segundo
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

// Fase 2: Limpia cachés viejas, toma control al instante y precarga PDFs sin estorbar
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(
      claves
        .filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
    await precargarPDFs();
  })());
});

async function conRango(req, guardado, esVideo) {
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  const tipo = esVideo ? "video/mp4" : (guardado.headers.get("Content-Type") || "application/octet-stream");
  if (!m) {
    return new Response(guardado.body, {
      status: 200,
      headers: { "Content-Type": tipo },
    });
  }
  const blob = await guardado.blob();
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
      // Si ya está en caché: entrega inmediata por flujo directo (zero-copy)
      if (guardado) {
        if (esPdf) {
          return new Response(guardado.body, {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Accept-Ranges": "none",
            },
          });
        }
        if (esVideo || pidePedazo) return conRango(req, guardado, esVideo);
        return guardado;
      }

      // Si aún no está en caché: cancela precarga en curso y descarga este archivo primero
      descargasUsuario++;
      if (controladorPrecarga) controladorPrecarga.abort();
      try {
        const res = await fetch(req);
        if (res.status === 200 && !pidePedazo) {
          await cache.put(clave, res.clone());
        } else if (esVideo && pidePedazo) {
          event.waitUntil(
            fetch(clave).then((r) => r.ok && cache.put(clave, r)).catch(() => {})
          );
        }
        return res;
      } catch (e) {
        return Response.error();
      } finally {
        descargasUsuario = Math.max(0, descargasUsuario - 1);
      }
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