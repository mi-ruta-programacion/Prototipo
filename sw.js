/* sw.js - Actualización independiente (solo SV): conserva caché v9,
   corrige rutas /Prototipo/recursos/ al vuelo y precarga PDFs + videos MP4. */
const SW_REVISION = "2026-12-05-v11";
const CACHE = "mi-ruta-gh-v10";                  // mantiene compatibilidad con index.html
const BASE = new URL("./", self.location.href).href;

const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

const PDFS = [
  "R1.pdf", "R2.pdf", "R3.pdf", "R4.pdf", "R5.pdf",
  "R6.pdf", "R7.pdf", "R8.pdf", "R9.pdf", "R10.pdf", "R10_extra.pdf",
  "R11.pdf", "R12.pdf", "R13.pdf", "R14.pdf", "R15.pdf",
  "R16.pdf", "R17.pdf", "R17_extra.pdf", "R18.pdf", "R19.pdf","R20.pdf"
].map((archivo) => BASE + "recursos/" + archivo);

const VIDEOS = [
  "R11-1.mp4", "R11-2.mp4", "R11-3.mp4"
].map((archivo) => BASE + "recursos/" + archivo);

const RECURSOS = [...PDFS, ...VIDEOS];

let descargasUsuario = 0;
let controladorPrecarga = null;

const esperarTurnoUsuario = () => new Promise((resolve) => {
  const id = setInterval(() => {
    if (descargasUsuario === 0) {
      clearInterval(id);
      resolve();
    }
  }, 150);
});

async function precargarRecursos() {
  const c = await caches.open(CACHE);
  const tamLote = 3;
  let i = 0;
  while (i < RECURSOS.length) {
    if (descargasUsuario > 0) {
      await esperarTurnoUsuario();
      continue;
    }
    const lote = [];
    while (lote.length < tamLote && i < RECURSOS.length) {
      const u = RECURSOS[i++];
      if (!(await c.match(u))) lote.push(u);
    }
    if (lote.length === 0) continue;

    controladorPrecarga = new AbortController();
    let abortado = false;
    await Promise.all(
      lote.map(async (u) => {
        try {
          const r = await fetch(u, { signal: controladorPrecarga.signal });
          if (r.ok) await c.put(u, r);
        } catch (e) {
          if (e && e.name === "AbortError") abortado = true;
        }
      })
    );
    controladorPrecarga = null;
    if (abortado) i = Math.max(0, i - tamLote);
  }
}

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

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(
      claves
        .filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
    await precargarRecursos();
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
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  // Normaliza /Prototipo/recursos/archivo -> BASE + recursos/archivo
  const matchRecurso = url.pathname.match(/\/(?:Prototipo\/)?recursos\/([^/]+)$/i);
  const esRecurso = Boolean(matchRecurso);
  const pathMin = url.pathname.toLowerCase();
  const esPdf = esRecurso && pathMin.endsWith(".pdf");
  const esVideo = esRecurso && pathMin.endsWith(".mp4");
  const esPagina = req.mode === "navigate" && !esRecurso;
  const pidePedazo = req.headers.has("range");

  if (!esRecurso && !req.url.startsWith(BASE)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const clave = esRecurso
      ? BASE + "recursos/" + decodeURIComponent(matchRecurso[1])
      : (esPagina ? BASE : req.url.split("#")[0]);

    const guardado = (await cache.match(clave)) || (esPagina ? await cache.match(BASE + "index.html") : undefined);

    if (esRecurso) {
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

      descargasUsuario++;
      if (controladorPrecarga) controladorPrecarga.abort();
      try {
        const res = await fetch(clave);
        if (res.status === 200) {
          await cache.put(clave, res.clone());
          if (esVideo || pidePedazo) return conRango(req, res, esVideo);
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