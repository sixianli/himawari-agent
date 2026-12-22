import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";
import { performServerHandshake } from "node:http2";
import { createServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { siteCertificate } from "./sign-in-site.ts";

const HANDSHAKE = 22;
const APPLICATION_DATA = 23;
const CHANGE_CIPHER_SPEC = 20;
const CLIENT_HELLO = 1;
const SERVER_HELLO = 2;
const ENCRYPTED_EXTENSIONS = 8;
const CERTIFICATE = 11;
const CERTIFICATE_VERIFY = 15;
const FINISHED = 20;
const AES_128_GCM_SHA256 = 0x1301;
const X25519 = 0x001d;
const ECDSA_P256_SHA256 = 0x0403;
const ALPN = 16;
const SUPPORTED_VERSIONS = 43;
const KEY_SHARE = 51;
const APPLICATION_SETTINGS = 17613;
const ACCEPT_CH_FRAME = 0x89;
const RECORD_BYTES = 16_000;
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

const ASKED_FOR = "Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List";

const sized = (bytes: number, value: Buffer): Buffer => {
  const length = Buffer.alloc(bytes);
  length.writeUIntBE(value.length, 0, bytes);
  return Buffer.concat([length, value]);
};
const u16 = (value: number): Buffer => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
};
const extension = (type: number, value: Buffer) => Buffer.concat([u16(type), sized(2, value)]);
const message = (type: number, value: Buffer) =>
  Buffer.concat([Buffer.from([type]), sized(3, value)]);
const sha256 = (value: Buffer) => createHash("sha256").update(value).digest();
const hmac = (key: Buffer, value: Buffer) => createHmac("sha256", key).update(value).digest();

function expand(secret: Buffer, label: string, context: Buffer, length: number): Buffer {
  const info = Buffer.concat([
    u16(length),
    sized(1, Buffer.from(`tls13 ${label}`)),
    sized(1, context),
    Buffer.from([1]),
  ]);
  return hmac(secret, info).subarray(0, length);
}

class RecordKeys {
  readonly #key: Buffer;
  readonly #iv: Buffer;
  #sequence = 0n;

  constructor(secret: Buffer) {
    this.#key = expand(secret, "key", Buffer.alloc(0), 16);
    this.#iv = expand(secret, "iv", Buffer.alloc(0), 12);
  }

  #nonce(): Buffer {
    const counter = Buffer.alloc(12);
    counter.writeBigUInt64BE(this.#sequence, 4);
    this.#sequence += 1n;
    return Buffer.from(this.#iv.map((byte, index) => byte ^ (counter[index] ?? 0)));
  }

  seal(type: number, value: Buffer): Buffer {
    const inner = Buffer.concat([value, Buffer.from([type])]);
    const header = Buffer.concat([Buffer.from([APPLICATION_DATA, 3, 3]), u16(inner.length + 16)]);
    const cipher = createCipheriv("aes-128-gcm", this.#key, this.#nonce()).setAAD(header);
    return Buffer.concat([header, cipher.update(inner), cipher.final(), cipher.getAuthTag()]);
  }

  open(header: Buffer, sealed: Buffer): { type: number; value: Buffer } {
    const decipher = createDecipheriv("aes-128-gcm", this.#key, this.#nonce())
      .setAAD(header)
      .setAuthTag(sealed.subarray(-16));
    const inner = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    let end = inner.length - 1;
    while (inner[end] === 0) end -= 1;
    return { type: inner[end] ?? 0, value: inner.subarray(0, end) };
  }
}

function readClientHello(body: Buffer) {
  let at = 34;
  const session = body.subarray(at + 1, at + 1 + (body[at] ?? 0));
  at += 1 + session.length;
  at += 2 + body.readUInt16BE(at);
  at += 1 + (body[at] ?? 0);
  const end = at + 2 + body.readUInt16BE(at);
  at += 2;
  const extensions = new Map<number, Buffer>();
  while (at < end) {
    const length = body.readUInt16BE(at + 2);
    extensions.set(body.readUInt16BE(at), body.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  const shares = extensions.get(KEY_SHARE) ?? Buffer.alloc(2);
  let publicKey: Buffer | null = null;
  for (let share = 2; share < shares.length; ) {
    const length = shares.readUInt16BE(share + 2);
    if (shares.readUInt16BE(share) === X25519)
      publicKey = shares.subarray(share + 4, share + 4 + length);
    share += 4 + length;
  }
  if (!publicKey) throw new Error("CLIENT_HELLO_WITHOUT_X25519");
  return { session, publicKey, takesSettings: extensions.has(APPLICATION_SETTINGS) };
}

export interface SiteThatAsksOnConnect {
  readonly origin: string;
  readonly host: string;
  readonly port: number;
  readonly trustedSpki: string;
  readonly asked: () => number;
  readonly answered: () => readonly string[];
  readonly close: () => Promise<void>;
}

export async function startSiteThatAsksOnConnect(
  host: string,
  html: string,
): Promise<SiteThatAsksOnConnect> {
  const { key, cert, spki } = await siteCertificate(host);
  const origin = `https://${host}`;
  const privateKey = createPrivateKey(key);
  const certificate = new X509Certificate(cert).raw;
  const question = Buffer.concat([sized(2, Buffer.from(origin)), sized(2, Buffer.from(ASKED_FOR))]);
  const settings = Buffer.concat([
    sized(3, question).subarray(0, 3),
    Buffer.from([ACCEPT_CH_FRAME, 0, 0, 0, 0, 0]),
    question,
  ]);
  const answered: string[] = [];
  const sockets = new Set<Socket>();
  let asked = 0;

  const serve = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let received = Buffer.alloc(0);
    let handshake = Buffer.alloc(0);
    let reading: RecordKeys | null = null;
    let writing: RecordKeys | null = null;
    let next: { reading: RecordKeys; writing: RecordKeys } | null = null;
    let plain: Duplex | null = null;

    const greet = (hello: Buffer) => {
      const { session, publicKey, takesSettings } = readClientHello(hello.subarray(4));
      const own = generateKeyPairSync("x25519");
      const shared = diffieHellman({
        privateKey: own.privateKey,
        publicKey: createPublicKey({
          key: Buffer.concat([X25519_SPKI_PREFIX, publicKey]),
          format: "der",
          type: "spki",
        }),
      });
      const ownShare = own.publicKey
        .export({ format: "der", type: "spki" })
        .subarray(X25519_SPKI_PREFIX.length);
      const serverHello = message(
        SERVER_HELLO,
        Buffer.concat([
          u16(0x0303),
          randomBytes(32),
          sized(1, session),
          u16(AES_128_GCM_SHA256),
          Buffer.from([0]),
          sized(
            2,
            Buffer.concat([
              extension(SUPPORTED_VERSIONS, u16(0x0304)),
              extension(KEY_SHARE, Buffer.concat([u16(X25519), sized(2, ownShare)])),
            ]),
          ),
        ]),
      );
      let transcript = Buffer.concat([hello, serverHello]);
      const nothing = sha256(Buffer.alloc(0));
      const early = hmac(Buffer.alloc(32), Buffer.alloc(32));
      const handshakeSecret = hmac(expand(early, "derived", nothing, 32), shared);
      const clientSecret = expand(handshakeSecret, "c hs traffic", sha256(transcript), 32);
      const serverSecret = expand(handshakeSecret, "s hs traffic", sha256(transcript), 32);
      reading = new RecordKeys(clientSecret);
      writing = new RecordKeys(serverSecret);
      const flight: Buffer[] = [];
      const say = (type: number, value: Buffer) => {
        const said = message(type, value);
        transcript = Buffer.concat([transcript, said]);
        flight.push(said);
      };
      if (takesSettings) asked += 1;
      say(
        ENCRYPTED_EXTENSIONS,
        sized(
          2,
          Buffer.concat([
            extension(ALPN, sized(2, sized(1, Buffer.from("h2")))),
            ...(takesSettings ? [extension(APPLICATION_SETTINGS, settings)] : []),
          ]),
        ),
      );
      say(
        CERTIFICATE,
        Buffer.concat([Buffer.from([0]), sized(3, Buffer.concat([sized(3, certificate), u16(0)]))]),
      );
      const signed = Buffer.concat([
        Buffer.alloc(64, 0x20),
        Buffer.from("TLS 1.3, server CertificateVerify\0"),
        sha256(transcript),
      ]);
      say(
        CERTIFICATE_VERIFY,
        Buffer.concat([u16(ECDSA_P256_SHA256), sized(2, sign("sha256", signed, privateKey))]),
      );
      const finishedKey = expand(serverSecret, "finished", Buffer.alloc(0), 32);
      say(FINISHED, hmac(finishedKey, sha256(transcript)));
      const master = hmac(expand(handshakeSecret, "derived", nothing, 32), Buffer.alloc(32));
      next = {
        reading: new RecordKeys(expand(master, "c ap traffic", sha256(transcript), 32)),
        writing: new RecordKeys(expand(master, "s ap traffic", sha256(transcript), 32)),
      };
      socket.write(
        Buffer.concat([
          Buffer.from([HANDSHAKE, 3, 3]),
          sized(2, serverHello),
          Buffer.from([CHANGE_CIPHER_SPEC, 3, 3, 0, 1, 1]),
          writing.seal(HANDSHAKE, Buffer.concat(flight)),
        ]),
      );
    };

    const open = () => {
      if (!next) return;
      ({ reading, writing } = next);
      const stream = new Duplex({
        read: () => undefined,
        write: (chunk: Buffer, _encoding, done) => {
          for (let at = 0; at < chunk.length; at += RECORD_BYTES)
            socket.write(
              (writing as RecordKeys).seal(APPLICATION_DATA, chunk.subarray(at, at + RECORD_BYTES)),
            );
          done();
        },
        final: (done) => {
          socket.end();
          done();
        },
      });
      socket.on("close", () => stream.destroy());
      plain = stream;
      const session = performServerHandshake(stream);
      session.on("error", () => socket.destroy());
      session.on("stream", (request, headers) => {
        answered.push(String(headers[":path"]));
        request.on("error", () => undefined);
        request.respond({ ":status": 200, "content-type": "text/html; charset=utf-8" });
        request.end(html);
      });
    };

    const understand = (value: Buffer) => {
      handshake = Buffer.concat([handshake, value]);
      while (handshake.length >= 4) {
        const length = 4 + handshake.readUIntBE(1, 3);
        if (handshake.length < length) return;
        const said = handshake.subarray(0, length);
        handshake = handshake.subarray(length);
        if (said[0] === CLIENT_HELLO) greet(said);
        if (said[0] === FINISHED) open();
      }
    };

    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      while (received.length >= 5) {
        const length = 5 + received.readUInt16BE(3);
        if (received.length < length) return;
        const header = received.subarray(0, 5);
        const body = received.subarray(5, length);
        received = received.subarray(length);
        if (header[0] === HANDSHAKE) understand(body);
        if (header[0] !== APPLICATION_DATA || !reading) continue;
        const { type, value } = reading.open(header, body);
        if (type === HANDSHAKE) understand(value);
        if (type === APPLICATION_DATA) plain?.push(value);
      }
    });
  };

  const server = createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    origin,
    host,
    port: typeof address === "object" && address ? address.port : 0,
    trustedSpki: spki,
    asked: () => asked,
    answered: () => [...answered],
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
