// Sends notifications to phones: web push encryption (RFC 8291) and sender
// identification (RFC 8292), using the crypto built into Workers.

export interface Subscription { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushKeys { publicKey: string; privateKey: JsonWebKey }
export type Sent = "ok" | "gone" | { problem: string };

const text = new TextEncoder();
const EC = "P-256";

export const toBase64Url = (b: Uint8Array): string =>
  btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const fromBase64Url = (s: string): Uint8Array =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const rawKey = async (k: CryptoKey) => new Uint8Array((await crypto.subtle.exportKey("raw", k)) as ArrayBuffer);

/** Only real push services, so the page can't be used to send requests elsewhere. */
export function validSubscription(s: unknown): s is Subscription {
  try {
    const { endpoint, keys } = s as Subscription;
    const url = new URL(endpoint);
    const key = fromBase64Url(keys.p256dh);
    return endpoint.length < 1000 && url.protocol === "https:" && !url.port && !url.username
      && /(^fcm\.googleapis\.com|\.google\.com|\.push\.apple\.com|\.push\.services\.mozilla\.com|\.notify\.windows\.com)$/.test(url.hostname)
      && key.length === 65 && key[0] === 4 && fromBase64Url(keys.auth).length === 16;
  } catch {
    return false;
  }
}

export async function newPushKeys(): Promise<PushKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: EC }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { publicKey: toBase64Url(await rawKey(pair.publicKey)), privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey };
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** `fixed` is only for checking against the published example. */
export async function encrypt(message: string, keys: Subscription["keys"], fixed?: { salt: Uint8Array; pair: CryptoKeyPair }): Promise<Uint8Array> {
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const pair = fixed?.pair ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: EC }, true, ["deriveBits"])) as CryptoKeyPair);
  const theirs = fromBase64Url(keys.p256dh), ours = await rawKey(pair.publicKey);
  const theirKey = await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: EC }, false, []);
  // Workers' types call this "$public"; the runtime wants the standard name.
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey } as never, pair.privateKey, 256));
  const secret = await hkdf(fromBase64Url(keys.auth), shared, join(text.encode("WebPush: info\0"), theirs, ours), 32);
  const contentKey = await hkdf(salt, secret, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, secret, text.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, join(text.encode(message), new Uint8Array([2]))));
  // Salt, record size 4096, then our public key and its length.
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed);
}

/** Proves to one push service that a message comes from this page. Good for 12 hours. */
export async function senderToken(service: string, contact: string, keys: PushKeys, now: number): Promise<string> {
  const part = (o: object) => toBase64Url(text.encode(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: service, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateKey, { name: "ECDSA", namedCurve: EC }, false, ["sign"]);
  return `${body}.${toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text.encode(body))))}`;
}

export async function sendPush(sub: Subscription, message: { title: string; body: string; tag: string }, token: string, publicKey: string): Promise<Sent> {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST", signal: AbortSignal.timeout(10_000), body: await encrypt(JSON.stringify(message), sub.keys),
      headers: {
        authorization: `vapid t=${token}, k=${publicKey}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream",
        // Old news isn't worth delivering to a phone that was off.
        ttl: String(6 * 3600), urgency: "high",
      },
    });
    await res.body?.cancel();
    if (res.ok) return "ok";
    return res.status === 404 || res.status === 410 ? "gone" : { problem: `The notification service answered ${res.status}.` };
  } catch {
    return { problem: "Couldn't reach the notification service." };
  }
}
