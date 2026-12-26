
const http = require("node:http");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 10000);
const BASE = "https://archive.org";
const MIN_YEAR = 1999;
const MAX_YEAR = new Date().getFullYear();

const manifest = {
  id: "community.maxim.legalfree",
  version: "2.0.0",
  name: "Кино 1999+ — бесплатное",
  description: "Фильмы с 1999 года из Internet Archive с открытой лицензией или статусом общественного достояния.",
  resources: ["catalog", "meta", "stream"],
  types: ["movie"],
  idPrefixes: ["ia_"],
  catalogs: [
    { type: "movie", id: "recent", name: "Фильмы с 1999 года" },
    { type: "movie", id: "latest", name: "Самые новые в архиве" },
    {
      type: "movie",
      id: "search",
      name: "Поиск фильмов",
      extra: [{ name: "search", isRequired: true }]
    }
  ],
  behaviorHints: { adult: false, configurable: false }
};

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

function permitted(item) {
  const license = String(item.licenseurl || "").toLowerCase();
  return license.includes("publicdomain") ||
    license.includes("creativecommons.org/publicdomain/zero");
}

async function iaSearch(query, rows = 100) {
  const params = new URLSearchParams({
    q: query,
    fl: "identifier,title,year,description,licenseurl,mediatype",
    rows: String(rows),
    page: "1",
    output: "json"
  });

  const response = await fetch(
    `${BASE}/advancedsearch.php?${params}`
  );

  if (!response.ok) {
    throw new Error(`Internet Archive: ${response.status}`);
  }

  const data = await response.json();
  return data.response?.docs || [];
}

function preview(item) {
  return {
    id: `ia_${item.identifier}`,
    type: "movie",
    name: item.title || item.identifier,
    poster: `${BASE}/services/img/${encodeURIComponent(item.identifier)}`,
    description: String(item.description || "")
      .replace(/<[^>]*>/g, "")
      .slice(0, 500),
    releaseInfo: item.year ? String(item.year) : undefined
  };
}

async function itemMeta(identifier) {
  const response = await fetch(
    `${BASE}/metadata/${encodeURIComponent(identifier)}`
  );

  if (!response.ok) {
    throw new Error(`Metadata: ${response.status}`);
  }

  return response.json();
}

async function chooseMp4(identifier) {
  const metadata = await itemMeta(identifier);

  if (!permitted({
    licenseurl: metadata.metadata?.licenseurl
  })) {
    return null;
  }

  const files = (metadata.files || []).filter(file =>
    /\.mp4$/i.test(file.name || "") &&
    !String(file.name).toLowerCase().includes("sample") &&
    Number(file.size || 0) > 1000000
  );

  files.sort((a, b) =>
    Number(b.size || 0) - Number(a.size || 0)
  );

  return files[0] || null;
}

function cleanSearch(value) {
  return String(value || "")
    .replace(/[+\-!(){}[\]^"~*?:\\/]/g, " ")
    .trim()
    .slice(0, 100);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    return send(res, 200, {});
  }

  const url = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`
  );

  const path = decodeURIComponent(url.pathname);

  try {
    if (path === "/manifest.json") {
      return send(res, 200, manifest);
    }

    const catalog = path.match(
      /^\/catalog\/movie\/([^/]+)\.json$/
    );

    if (catalog) {
      const id = catalog[1];
      const search = cleanSearch(url.searchParams.get("search"));

      let query =
        `mediatype:movies AND year:[${MIN_YEAR} TO ${MAX_YEAR}]`;

      if (id === "search") {
        if (!search) {
          return send(res, 200, { metas: [] });
        }

        query =
          `(${search}) AND mediatype:movies AND year:[${MIN_YEAR} TO ${MAX_YEAR}]`;
      }

      if (!["recent", "latest", "search"].includes(id)) {
        return send(res, 404, { error: "Unknown catalog" });
      }

      const documents = await iaSearch(query, 100);

      const results = documents
        .filter(permitted)
        .filter(item => {
          const year = Number(item.year);
          return year >= MIN_YEAR && year <= MAX_YEAR;
        })
        .sort((a, b) => Number(b.year) - Number(a.year))
        .map(preview);

      return send(res, 200, {
        metas: results.slice(0, 50)
      });
    }

    const metaRoute = path.match(
      /^\/meta\/movie\/ia_(.+)\.json$/
    );

    if (metaRoute) {
      const identifier = metaRoute[1];
      const metadata = await itemMeta(identifier);
      const item = metadata.metadata || {};

      if (!permitted({ licenseurl: item.licenseurl })) {
        return send(res, 200, { meta: null });
      }

      const year = Number(item.year);

      if (year < MIN_YEAR || year > MAX_YEAR) {
        return send(res, 200, { meta: null });
      }

      return send(res, 200, {
        meta: {
          ...preview({
            identifier,
            title: item.title,
            year: item.year,
            description: item.description
          }),
          genres: ["Бесплатное кино"],
          website: `${BASE}/details/${encodeURIComponent(identifier)}`
        }
      });
    }

    const streamRoute = path.match(
      /^\/stream\/movie\/ia_(.+)\.json$/
    );

    if (streamRoute) {
      const identifier = streamRoute[1];
      const file = await chooseMp4(identifier);

      if (!file) {
        return send(res, 200, { streams: [] });
      }

      const filePath = file.name
        .split("/")
        .map(encodeURIComponent)
        .join("/");

      const streamUrl =
        `${BASE}/download/${encodeURIComponent(identifier)}/${filePath}`;

      return send(res, 200, {
        streams: [{
          name: "Internet Archive",
          title: "Бесплатный источник · MP4",
          url: streamUrl
        }]
      });
    }

    return send(res, 404, { error: "Not found" });

  } catch (error) {
    console.error(error);

    return send(res, 502, {
      error: "Источник временно недоступен"
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Addon running on port ${PORT}`);
  console.log(`Manifest: http://localhost:${PORT}/manifest.json`);
});
