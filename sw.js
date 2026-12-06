/* sw.js - Optimización de velocidad: pool de 6 descargas simultáneas,
   lectura instantánea en RAM para PDF/MP4 sin conexión y caché primero. */
const SW_REV = "2026-12-05-fast";
const CACHE = "mi-ruta-gh-v12"; // mantiene compatibilidad directa con index.html
const BASE = new URL("./", self.location.href).href;

const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

const PDFS = [
  "R1.pdf", "R2.pdf", "R3.pdf", "R4.pdf", "R5.pdf",
  "R6.pdf", "R7.pdf", "R8.pdf", "R9.pdf", "R10.pdf", "R10_extra.pdf",
  "R11.pdf", "R12.pdf", "R13.pdf", "R14.pdf", "R15.pdf",
  "R16.pdf", "R17.pdf", "R17_extra.pdf", "R18.pdf", "R19.pdf", "R20.pdf"
].map((f) => BASE + "recursos/" + f);

const VIDEOS = [
  "R11-1.mp4", "R11-2.mp4", "R11-3.mp4"
].map((f) => BASE + "recursos/" + f);

// Prioriza los 22 PDF y luego descarga los 3 videos
const RECURSOS = [...PDFS, ...VIDEOS];

let descargasUsuario = 0;
let controladorPrecarga = null;

// Caché en RAM para los últimos 2 archivos abiertos (acelera rangos 206 de video/PDF)
const memoriaBuffers = new Map();

async function obtenerBuffer(clave, guardado) {
  if (memoriaBuffers.has(clave)) return memoriaBuffers.get(clave);
  const buf = await guardado.arrayBuffer();
  if (memoriaBuffers.size >= 2) {
    const primeraClave = memoriaBuffers.keys().next().value;
    memoriaBuffers.delete(primeraClave);
  }
  memoriaBuffers.set(clave, buf);
  return buf;
}

const esperarLibre = () => new Promise((resolve) => {
  const id = setInterval(() => {
    if (descargasUsuario === 0) { clearInterval(id); resolve(); }
  }, 100);
});

async function precargarTodo() {
  const c = await caches.open(CACHE);
  const existentes = new Set((await c.keys()).map((r) => r.url));
  const pendientes = RECURSOS.filter((u) => !existentes.has(u));
  if (!pendientes.length) return;

  let cursor = 0;
  const CONCURRENCIA = 6;

  async function trabajador() {
    while (cursor < pendientes.length) {
      if (descargasUsuario > 0) {
        await esperarLibre();
        continue;
      }
      const idx = cursor++;
      const url = pendientes[idx];
      if (await c.match(url)) continue;

      const ctrl = controladorPrecarga;
      try {
        const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined });
        if (res && res.ok) await c.put(url, res);
      } catch (e) {
        if (e && e.name === "AbortError") {
          cursor = Math.min(cursor, idx);
        }
      }
    }
  }

  while (cursor < pendientes.length) {
    if (descargasUsuario > 0) {
      await esperarLibre();
      continue;
    }
    controladorPrecarga = new AbortController();
    const pool = Array.from({ length: Math.min(CONCURRENCIA, pendientes.length - cursor) }, () => trabajador());
    await Promise.all(pool);
    controladorPrecarga = null;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(INICIO.map(async (u) => {
      try {
        const r = await fetch(u, { cache: "reload" });
        if (r && r.ok) await c.put(u, r);
      } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(
      claves.filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE).map((k) => caches.delete(k))
    );
    await self.clients.claim();
    precargarTodo();
  })());
});

async function responderRecursoCacheado(req, clave, guardado, tipo) {
  const rangeHeader = req.headers.get("range");
  if (!rangeHeader) {
    const headers = new Headers({
      "Content-Type": tipo,
      "Accept-Ranges": "bytes",
    });
    const len = guardado.headers.get("Content-Length");
    if (len) headers.set("Content-Length", len);
    return new Response(guardado.body, { status: 200, headers });
  }

  const buf = await obtenerBuffer(clave, guardado);
  const total = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!m) {
    return new Response(buf, {
      status: 200,
      headers: { "Content-Type": tipo, "Content-Length": String(total), "Accept-Ranges": "bytes" },
    });
  }

  const ini = m[1] === "" ? Math.max(total - Number(m[2]), 0) : Number(m[1]);
  const fin = m[1] === "" || m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  if (ini >= total || ini > fin) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + total } });
  }

  const trozo = buf.slice(ini, fin + 1);
  return new Response(trozo, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": tipo,
      "Accept-Ranges": "bytes",
      "Content-Range": "bytes " + ini + "-" + fin + "/" + total,
      "Content-Length": String(trozo.byteLength),
    },
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  const matchRec = url.pathname.match(/\/(?:Prototipo\/)?recursos\/([^/]+)$/i);
  const esRecurso = Boolean(matchRec);
  const pathMin = url.pathname.toLowerCase();
  const esPdf = esRecurso && pathMin.endsWith(".pdf");
  const esVideo = esRecurso && pathMin.endsWith(".mp4");
  const esPagina = req.mode === "navigate" && !esRecurso;

  if (!esRecurso && !req.url.startsWith(BASE)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const clave = esRecurso
      ? BASE + "recursos/" + decodeURIComponent(matchRec[1])
      : (esPagina ? BASE : req.url.split("#")[0]);

    const guardado = (await cache.match(clave)) || (esPagina ? await cache.match(BASE + "index.html") : undefined);

    if (esRecurso) {
      if (guardado) {
        const tipo = esPdf
          ? "application/pdf"
          : (esVideo ? "video/mp4" : (guardado.headers.get("Content-Type") || "application/octet-stream"));
        return responderRecursoCacheado(req, clave, guardado, tipo);
      }

      descargasUsuario++;
      if (controladorPrecarga) controladorPrecarga.abort();
      try {
        const res = await fetch(clave);
        if (res && res.status === 200) {
          await cache.put(clave, res.clone());
          const tipo = esPdf
            ? "application/pdf"
            : (esVideo ? "video/mp4" : (res.headers.get("Content-Type") || "application/octet-stream"));
          return responderRecursoCacheado(req, clave, res, tipo);
        }
        return res;
      } catch (e) {
        return fetch(req);
      } finally {
        descargasUsuario = Math.max(0, descargasUsuario - 1);
      }
    }

    // Caché primero con actualización en segundo plano (apertura inmediata offline)
    const actualizar = fetch(req).then((res) => {
      if (res && res.status === 200) cache.put(clave, res.clone());
      return res;
    });
    if (guardado) {
      event.waitUntil(actualizar.catch(() => {}));
      return guardado;
    }
    try {
      return await actualizar;
    } catch (e) {
      return new Response("Sin conexión.", { status: 503 });
    }
  })());
});