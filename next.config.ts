import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["@prisma/client"],
  turbopack: { root: process.cwd() },
};

export default config;
