import { test } from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

// the lights only trust what's in roots.h, and a missing or mangled root looks like a dead server
const src = readFileSync(new URL("../../firmware/status_light/roots.h", import.meta.url), "utf8");
const pem = [...src.matchAll(/^"(.*)\\n";?$/gm)].map((m) => m[1]).join("\n");
const certs = (pem.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) ?? []).map((c) => new X509Certificate(c));

test("firmware trusts let's encrypt and google roots", () => {
  assert.deepEqual(
    certs.map((c) => [/CN=(.*)/.exec(c.subject)?.[1], c.fingerprint256.replaceAll(":", "").slice(0, 16)]),
    [
      ["ISRG Root X1", "96BCEC06264976F3"],
      ["ISRG Root X2", "69729B8E15A86EFC"],
      ["GTS Root R1", "D947432ABDE7B7FA"],
      ["GTS Root R4", "349DFA4058C5E263"],
    ],
  );
});

test("firmware roots are real self-signed cas with a year left", () => {
  const nextYear = Date.now() + 365 * 86_400_000;
  for (const c of certs) {
    assert.ok(c.ca && c.verify(c.publicKey), c.subject);
    assert.ok(Date.parse(c.validTo) > nextYear, `${c.subject} expires ${c.validTo}`);
  }
});
