const http = require("node:http");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 7000);
const BASE = "https://archive.org";
const manifest = {
  id: "community.maxim.legalfree",
  version: "1.0.0",
  name: "Бесплатное легальное кино",
  description: "Фильмы из Internet Archive с открытой лицензией или статусом общественного достояния. Доступность зависит от региона и правообладательских отметок.",
  resources: ["catalog", "meta", "stream"],
  types: ["movie"],
  idPrefixes: ["ia_"],
  catalogs: [
    { type: "movie", id: "public_domain", name: "Общественное достояние" },
    { type: "movie", id: "prelinger", name: "Архив Prelinger" },
    { type: "movie", id: "search", name: "Поиск по архиву", extra: [{ name: "search", isRequired: true }] }
  ],
  behaviorHints: { adult: false, configurable: false }
};

const esc = s => String(s || "").replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));

function send(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "public, max-age=300"
  });
  res.end(JSON.stringify(data));
}

async function iaSearch(q, rows = 30) {
  const params = new URLSearchParams({
    q,
    fl: ["identifier","title","year","description","licenseurl","mediatype"].join(","),
    rows: String(rows),
    page: "1",
    output: "json"
  });
  const r = await fetch(`${BASE}/advancedsearch.php?${params}`);
  if (!r.ok) throw new Error(`Internet Archive search: ${r.status}`);
  const j = await r.json();
  return j.response?.docs || [];
}

function permitted(item) {
  const lic = String(item.licenseurl || "").toLowerCase();
  // Only records explicitly marked public-domain or CC0 are included.
  return lic.includes("publicdomain") || lic.includes("creativecommons.org/publicdomain/zero");
}

function preview(item) {
  return {
    id: `ia_${item.identifier}`,
    type: "movie",
    name: item.title || item.identifier,
    poster: `https://archive.org/services/img/${encodeURIComponent(item.identifier)}`,
    description: String(item.description || "").replace(/<[^>]*>/g, "").slice(0, 500),
    releaseInfo: item.year ? String(item.year) : undefined
  };
}

async function itemMeta(identifier) {
  const r = await fetch(`${BASE}/metadata/${encodeURIComponent(identifier)}`);
  if (!r.ok) throw new Error(`Internet Archive metadata: ${r.status}`);
  return r.json();
}

async function chooseMp4(identifier) {
  const meta = await itemMeta(identifier);
  const lic = String(meta.metadata?.licenseurl || "").toLowerCase();
  if (!(lic.includes("publicdomain") || lic.includes("creativecommons.org/publicdomain/zero"))) return null;
  const files = (meta.files || []).filter(f =>
    /\.mp4$/i.test(f.name || "") &&
    !String(f.name).toLowerCase().includes("sample") &&
    Number(f.size || 0) > 1000000
  );
  files.sort((a,b) => Number(b.size || 0) - Number(a.size || 0));
  return files[0] || null;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 200, {});
  const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = decodeURIComponent(u.pathname);

  try {
    if (p === "/manifest.json") return send(res, 200, manifest);

    const cat = p.match(/^\/catalog\/movie\/([^/]+)\.json$/);
    if (cat) {
      const id = cat[1];
      const search = u.searchParams.get("search");
      let q;
      if (id === "prelinger") q = "collection:prelinger AND mediatype:movies";
      else if (id === "search" && search) q = `(${search.replace(/[+\-!(){}[\]^"~*?:\\/]/g, " ")}) AND mediatype:movies`;
      else q = "mediatype:movies AND licenseurl:(*publicdomain* OR *creativecommons.org/publicdomain/zero*)";
      const docs = await iaSearch(q, 60);
      const metas = docs.filter(permitted).map(preview);
      return send(res, 200, { metas });
    }

    const metaRoute = p.match(/^\/meta\/movie\/ia_(.+)\.json$/);
    if (metaRoute) {
      const identifier = metaRoute[1];
      const m = await itemMeta(identifier);
      const lic = String(m.metadata?.licenseurl || "").toLowerCase();
      if (!(lic.includes("publicdomain") || lic.includes("creativecommons.org/publicdomain/zero")))
        return send(res, 200, { meta: null });
      const base = preview({
        identifier,
        title: m.metadata?.title,
        year: m.metadata?.year,
        description: m.metadata?.description
      });
      return send(res, 200, { meta: {
        ...base,
        genres: ["Общественное достояние"],
        runtime: m.metadata?.runtime,
        website: `${BASE}/details/${encodeURIComponent(identifier)}`
      }});
    }

    const streamRoute = p.match(/^\/stream\/movie\/ia_(.+)\.json$/);
    if (streamRoute) {
      const identifier = streamRoute[1];
      const file = await chooseMp4(identifier);
      if (!file) return send(res, 200, { streams: [] });
      const url = `${BASE}/download/${encodeURIComponent(identifier)}/${file.name.split("/").map(encodeURIComponent).join("/")}`;
      return send(res, 200, { streams: [{
        name: "Internet Archive",
        title: "Бесплатный легальный источник · MP4",
        url
      }]});
    }

    return send(res, 404, { error: "Not found" });
  } catch (e) {
    return send(res, 502, { error: "Источник временно недоступен", detail: e.message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Addon running on port ${PORT}`);
  console.log(`Manifest: http://localhost:${PORT}/manifest.json`);
});