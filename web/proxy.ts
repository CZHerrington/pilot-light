import { NextResponse, type NextRequest } from "next/server";
import { ipAllowed, parseAllowlist } from "./lib/ip.ts";

// two doors:
//   /api/status -> DEVICE_ALLOW (guest network egress), token checked in the route
//   everything else (ui + server actions) -> ADMIN_ALLOW (vpn egress)
// unset list = wide open, which is what you want locally and nowhere else

const ADMIN = parseAllowlist(process.env.ADMIN_ALLOW);
const DEVICE = parseAllowlist(process.env.DEVICE_ALLOW);

function clientIp(req: NextRequest): string {
  // vercel overwrites both of these, so they can't be spoofed from outside
  return req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "";
}

export function proxy(req: NextRequest) {
  const isDevice = req.nextUrl.pathname === "/api/status";
  const list = isDevice ? DEVICE : ADMIN;
  if (list.length === 0) return NextResponse.next();

  const ip = clientIp(req);
  if (ip && ipAllowed(ip, list)) return NextResponse.next();

  return new NextResponse(isDevice ? "forbidden" : "this board is only reachable from the vpn", {
    status: 403,
    headers: { "content-type": "text/plain" },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
