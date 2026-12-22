import { expect, it } from "vitest";
import { encrypt, fromBase64Url, newPushKeys, senderToken, toBase64Url, validSubscription } from "../src/push.ts";

// The worked example in RFC 8291, section 5.
const UA = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const AS = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";

it("encrypts exactly like the published example", async () => {
  const raw = fromBase64Url(AS), x = toBase64Url(raw.slice(1, 33)), y = toBase64Url(raw.slice(33));
  const jwk = { kty: "EC", crv: "P-256", x, y }, ec = { name: "ECDH", namedCurve: "P-256" };
  const pair = {
    publicKey: await crypto.subtle.importKey("jwk", jwk, ec, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, ec, true, ["deriveBits"]),
  } as CryptoKeyPair;
  const out = await encrypt("When I grow up, I want to be a watermelon", { p256dh: UA, auth: AUTH }, { salt: fromBase64Url("DGv6ra1nlYgDCS1FRnbzlw"), pair });
  expect(toBase64Url(out)).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

it("signs a token the public key can check", async () => {
  const keys = await newPushKeys();
  const [head, body, sig] = (await senderToken("https://web.push.apple.com", "https://x.workers.dev", keys, 1000)).split(".");
  const key = await crypto.subtle.importKey("raw", fromBase64Url(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64Url(sig), new TextEncoder().encode(`${head}.${body}`))).toBe(true);
  expect(JSON.parse(atob(body))).toEqual({ aud: "https://web.push.apple.com", exp: 43201, sub: "https://x.workers.dev" });
});

it("accepts only real push services", () => {
  const ok = (endpoint: string, keys = { p256dh: UA, auth: AUTH }) => validSubscription({ endpoint, keys });
  expect(["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/x"].map((e) => ok(e))).toEqual([true, true, true]);
  expect(["http://fcm.googleapis.com/x", "https://evil.com/", "https://evilfcm.googleapis.com/", "https://fcm.googleapis.com.evil.com/", "https://fcm.googleapis.com:8443/", "junk"].map((e) => ok(e))).toEqual(Array(6).fill(false));
  expect(ok("https://fcm.googleapis.com/x", { p256dh: "AAAA", auth: AUTH })).toBe(false);
  expect(validSubscription(null)).toBe(false);
});
