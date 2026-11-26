import type { NextConfig } from "next";

const config: NextConfig = {
  // let `next dev` serve its js when the board is opened by lan ip, otherwise the page never hydrates
  // and cell dropdowns silently don't save. dev only, ignored in prod
  allowedDevOrigins: ["192.168.*.*"],
  experimental: {
    agentUpgrade: "security",
  },
};

export default config;
