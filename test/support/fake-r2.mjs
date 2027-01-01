import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const xml = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function unwrapped(body) {
  const parts = [];
  let at = 0;
  while (at < body.length) {
    const end = body.indexOf("\r\n", at);
    const size = Number.parseInt(body.subarray(at, end).toString().split(";")[0], 16);
    if (!size) break;
    parts.push(body.subarray(end + 2, end + 2 + size));
    at = end + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

export async function startFakeR2({ accessKeys = null } = {}) {
  const buckets = new Map();
  const uploads = new Map();
  const requests = [];
  let now = () => Date.now();
  let broken = null;
  let slow = null;
  const bucket = (name) => {
    if (!buckets.has(name)) buckets.set(name, { objects: new Map(), locks: [], expiry: [] });
    return buckets.get(name);
  };
  const age = (object) => (now() - object.at) / 1000;
  const expire = (store) => {
    for (const [key, object] of store.objects)
      if (
        !locked(store, key) &&
        store.expiry.some(({ prefix, seconds }) => key.startsWith(prefix) && age(object) >= seconds)
      )
        store.objects.delete(key);
  };
  const locked = (store, key) => {
    const object = store.objects.get(key);
    return (
      object !== undefined &&
      store.locks.some(({ prefix, seconds }) => key.startsWith(prefix) && age(object) < seconds)
    );
  };
  const server = createServer(async (request, response) => {
    const chunks = [];
    try {
      for await (const chunk of request) chunks.push(chunk);
    } catch {
      return;
    }
    const url = new URL(request.url, "http://r2");
    const [, name, ...rest] = url.pathname.split("/");
    const key = decodeURIComponent(rest.join("/"));
    const query = url.searchParams;
    const answer = (status, headers = {}, body = "") => {
      response.writeHead(status, headers);
      response.end(request.method === "HEAD" ? undefined : body);
    };
    const refuse = (status, code) =>
      answer(
        status,
        { "content-type": "application/xml" },
        `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`,
      );
    requests.push({ method: request.method, bucket: name, key });
    if (broken?.({ method: request.method, bucket: name, key })) return request.socket.destroy();
    const copying = request.headers["x-amz-copy-source"] !== undefined;
    const pause = slow?.({ method: request.method, bucket: name, key, copying });
    if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
    const who = /Credential=([^/]+)\//u.exec(request.headers.authorization ?? "")?.[1];
    if (accessKeys && !accessKeys.includes(who)) return refuse(403, "AccessDenied");
    if (!buckets.has(name)) return refuse(404, "NoSuchBucket");
    const store = bucket(name);
    expire(store);
    const raw = Buffer.concat(chunks);
    const body = String(request.headers["x-amz-content-sha256"]).startsWith("STREAMING")
      ? unwrapped(raw)
      : raw;
    const metadata = Object.fromEntries(
      Object.entries(request.headers).filter(([header]) => header.startsWith("x-amz-meta-")),
    );
    const save = (content, kept) => {
      const etag = `"${createHash("md5").update(content).digest("hex")}"`;
      store.objects.set(key, { content, metadata: kept, etag, at: now() });
      return etag;
    };
    if (request.method === "GET" && !key) {
      const prefix = query.get("prefix") ?? "";
      const delimiter = query.get("delimiter");
      const folders = new Set();
      const listed = [];
      for (const [found, object] of [...store.objects].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!found.startsWith(prefix)) continue;
        const cut = delimiter ? found.indexOf(delimiter, prefix.length) : -1;
        if (cut >= 0) folders.add(found.slice(0, cut + 1));
        else
          listed.push(
            `<Contents><Key>${xml(found)}</Key><LastModified>${new Date(object.at).toISOString()}</LastModified><ETag>${xml(object.etag)}</ETag><Size>${object.content.length}</Size></Contents>`,
          );
      }
      return answer(
        200,
        { "content-type": "application/xml" },
        `<?xml version="1.0"?><ListBucketResult><Name>${name}</Name><IsTruncated>false</IsTruncated>${listed.join("")}${[...folders].map((folder) => `<CommonPrefixes><Prefix>${xml(folder)}</Prefix></CommonPrefixes>`).join("")}</ListBucketResult>`,
      );
    }
    if (request.method === "GET" || request.method === "HEAD") {
      const object = store.objects.get(key);
      if (!object) return refuse(404, "NoSuchKey");
      const headers = {
        ...object.metadata,
        etag: object.etag,
        "last-modified": new Date(object.at).toUTCString(),
        "accept-ranges": "bytes",
        "content-type": "application/octet-stream",
      };
      const range = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.range ?? "");
      const size = object.content.length;
      const from = range ? (range[1] ? Number(range[1]) : size - Number(range[2])) : 0;
      const to = range?.[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      const part = object.content.subarray(from, to + 1);
      return answer(
        range ? 206 : 200,
        {
          ...headers,
          "content-length": part.length,
          ...(range ? { "content-range": `bytes ${from}-${to}/${size}` } : {}),
        },
        part,
      );
    }
    if (request.method === "PUT" && query.has("partNumber")) {
      const upload = uploads.get(query.get("uploadId"));
      if (!upload) return refuse(404, "NoSuchUpload");
      upload.parts.set(Number(query.get("partNumber")), body);
      return answer(200, { etag: `"${createHash("md5").update(body).digest("hex")}"` });
    }
    if (request.method === "POST" && query.has("uploads")) {
      const id = randomUUID();
      uploads.set(id, { metadata, parts: new Map() });
      return answer(
        200,
        { "content-type": "application/xml" },
        `<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>${name}</Bucket><Key>${xml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      );
    }
    if (request.method === "DELETE" && query.has("uploadId")) {
      uploads.delete(query.get("uploadId"));
      return answer(204);
    }
    if (locked(store, key)) return refuse(409, "ObjectLockedByBucketPolicy");
    if (request.method === "POST" && query.has("uploadId")) {
      const upload = uploads.get(query.get("uploadId"));
      uploads.delete(query.get("uploadId"));
      const etag = save(
        Buffer.concat([...upload.parts].sort(([a], [b]) => a - b).map(([, part]) => part)),
        upload.metadata,
      );
      return answer(
        200,
        { "content-type": "application/xml" },
        `<?xml version="1.0"?><CompleteMultipartUploadResult><Bucket>${name}</Bucket><Key>${xml(key)}</Key><ETag>${xml(etag)}</ETag></CompleteMultipartUploadResult>`,
      );
    }
    const source = request.headers["x-amz-copy-source"];
    if (request.method === "PUT" && source) {
      const [, from] = /^\/?[^/]+\/(.*)$/u.exec(decodeURIComponent(source));
      const original = store.objects.get(from);
      if (!original) return refuse(404, "NoSuchKey");
      const replaced = request.headers["x-amz-metadata-directive"] === "REPLACE";
      const etag = save(original.content, replaced ? metadata : original.metadata);
      return answer(
        200,
        { "content-type": "application/xml" },
        `<?xml version="1.0"?><CopyObjectResult><ETag>${xml(etag)}</ETag><LastModified>${new Date(now()).toISOString()}</LastModified></CopyObjectResult>`,
      );
    }
    if (request.method === "PUT") return answer(200, { etag: save(body, metadata) });
    if (request.method === "DELETE") {
      store.objects.delete(key);
      return answer(204);
    }
    return refuse(501, "NotImplemented");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    bucket,
    requests,
    at: (clock) => {
      now = clock;
    },
    breakWhen: (rule) => {
      broken = rule;
    },
    slowWhen: (rule) => {
      slow = rule;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
