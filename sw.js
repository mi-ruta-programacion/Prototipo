/* sw.js - v14: limpia cachés previas, precarga rápida en 6 hilos,
   prioriza videos MP4 y sirve PDFs/videos desde RAM (< 1 ms) sin conexión. */
const VERSION = "v14";
const CACHE = "mi-ruta-gh-" + VERSION;
const BASE = new URL("./", self.location.href).href;

const INICIO = [BASE, BASE + "index.html", BASE + "rutas.json"];

const VIDEOS = [
  "R11-1.mp4", "R11-2.mp4", "R11-3.mp4"
].map((f) => BASE + "recursos/" + f);

const PDFS = [
  "R1.pdf", "R2.pdf", "R3.pdf", "R4.pdf", "R5.pdf",
  "R6.pdf", "R7.pdf", "R8.pdf", "R9.pdf", "R10.pdf", "R10_extra.pdf",
  "R11.pdf", "R12.pdf", "R13.pdf", "R14.pdf", "R15.pdf",
  "R16.pdf", "R17.pdf", "R17_extra.pdf", "R18.pdf", "R19.pdf", "R20.pdf"
].map((f) => BASE + "recursos/" + f);

// Intercala videos al inicio para tenerlos listos rápido sin retrasar el resto
const RECURSOS = [
  VIDEOS[0], ...PDFS.slice(0, 4),
  VIDEOS[1], ...PDFS.slice(4, 10),
  VIDEOS[2], ...PDFS.slice(10)
];

let descargasUsuario = 0;
let controladorPrecarga = null;
const descargasEnCurso = new Set();

// Buffers en RAM para los últimos 6 archivos abiertos (lectura < 1 ms y rangos 206 fluidos)
const memoriaBuffers = new Map();
const promesasLectura = new Map();

async function obtenerBuffer(clave, guardado) {
  if (memoriaBuffers.has(clave)) {
    const buf = memoriaBuffers.get(clave);
    memoriaBuffers.delete(clave);
    memoriaBuffers.set(clave, buf);
    return buf;
  }
  if (promesasLectura.has(clave)) {
    return promesasLectura.get(clave);
  }
  const promesa = guardado.arrayBuffer().then((buf) => {
    promesasLectura.delete(clave);
    if (memoriaBuffers.size >= 6) {
      const masAntiguo = memoriaBuffers.keys().next().value;
      memoriaBuffers.delete(masAntiguo);
    }
    memoriaBuffers.set(clave, buf);
    return buf;
  }).catch((err) => {
    promesasLectura.delete(clave);
    throw err;
  });

  promesasLectura.set(clave, promesa);
  return promesa;
}

async function precalentarVideos() {
  const c = await caches.open(CACHE);
  await Promise.all(VIDEOS.map(async (u) => {
    try {
      const g = await c.match(u);
      if (g) await obtenerBuffer(u, g);
    } catch (e) {}
  }));
}

const esperarTurno = () => new Promise((resolve) => {
  const id = setInterval(() => {
    if (descargasUsuario === 0) { clearInterval(id); resolve(); }
  }, 50);
});

async function precargarRapido() {
  const c = await caches.open(CACHE);
  const existentes = new Set((await c.keys()).map((r) => r.url));
  const pendientes = RECURSOS.filter((u) => !existentes.has(u));
  if (!pendientes.length) {
    await precalentarVideos();
    return;
  }

  let cursor = 0;
  const CONCURRENCIA = 6;

  async function hilo() {
    while (cursor < pendientes.length) {
      if (descargasUsuario > 0) {
        await esperarTurno();
        continue;
      }
      const idx = cursor++;
      const url = pendientes[idx];
      if (descargasEnCurso.has(url) || (await c.match(url))) continue;

      const ctrl = controladorPrecarga;
      descargasEnCurso.add(url);
      try {
        const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined });
        if (res && res.ok) {
          await c.put(url, res);
          if (url.endsWith(".mp4")) {
            const g = await c.match(url);
            if (g) obtenerBuffer(url, g).catch(() => {});
          }
        }
      } catch (e) {
        if (e && e.name === "AbortError") {
          cursor = Math.min(cursor, idx);
        }
      } finally {
        descargasEnCurso.delete(url);
      }
    }
  }

  while (cursor < pendientes.length) {
    if (descargasUsuario > 0) {
      await esperarTurno();
      continue;
    }
    controladorPrecarga = new AbortController();
    const pool = Array.from(
      { length: Math.min(CONCURRENCIA, pendientes.length - cursor) },
      () => hilo()
    );
    await Promise.all(pool);
    controladorPrecarga = null;
  }

  await precalentarVideos();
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
    // Borra cualquier caché anterior de la app (v12, v11, etc.)
    const claves = await caches.keys();
    await Promise.all(
      claves.filter((k) => k.startsWith("mi-ruta-gh-") && k !== CACHE).map((k) => caches.delete(k))
    );
    await self.clients.claim();
    precargarRapido();
  })());
});

async function responderRAM(req, clave, guardado, tipo) {
  const buf = await obtenerBuffer(clave, guardado);
  const total = buf.byteLength;
  const rangeHeader = req.headers.get("range");

  if (!rangeHeader) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": tipo,
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000",
      },
    });
  }

  const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!m) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": tipo,
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
      },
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
      const tipo = esPdf
        ? "application/pdf"
        : (esVideo ? "video/mp4" : "application/octet-stream");

      if (guardado) {
        return responderRAM(req, clave, guardado, tipo);
      }

      descargasUsuario++;
      if (controladorPrecarga) controladorPrecarga.abort();
      try {
        if (esVideo && req.headers.has("range")) {
          if (!descargasEnCurso.has(clave)) {
            descargasEnCurso.add(clave);
            event.waitUntil(
              fetch(clave)
                .then(async (r) => {
                  if (r && r.status === 200) {
                    await cache.put(clave, r);
                    const g = await cache.match(clave);
                    if (g) obtenerBuffer(clave, g).catch(() => {});
                  }
                })
                .catch(() => {})
                .finally(() => descargasEnCurso.delete(clave))
            );
          }
          return await fetch(req);
        }

        const res = await fetch(clave);
        if (res && res.status === 200) {
          await cache.put(clave, res.clone());
          return responderRAM(req, clave, res, tipo);
        }
        return res;
      } catch (e) {
        return new Response("Recurso no disponible sin conexión.", { status: 503 });
      } finally {
        descargasUsuario = Math.max(0, descargasUsuario - 1);
      }
    }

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