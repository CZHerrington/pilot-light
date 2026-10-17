// tiny allowlist matcher. ipv4 cidrs, plus exact match for anything else (ipv6)

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function parseAllowlist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ipAllowed(ip: string, list: string[]): boolean {
  const ip4 = v4ToInt(ip.replace(/^::ffff:/, ""));
  for (const entry of list) {
    const [base, bitsRaw] = entry.split("/");
    const base4 = v4ToInt(base);
    if (ip4 !== null && base4 !== null) {
      const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
      if (!(bits >= 0 && bits <= 32)) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if (((ip4 & mask) >>> 0) === ((base4 & mask) >>> 0)) return true;
    } else if (entry.toLowerCase() === ip.toLowerCase()) {
      return true;
    }
  }
  return false;
}
