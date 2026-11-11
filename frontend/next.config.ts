import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  // This app lives in frontend/, next to the Hardhat lockfile.
  // Pin the root so Next does not walk up and treat the contracts package as the app.
  turbopack: {
    root: path.dirname(fileURLToPath(import.meta.url)),
  },
};

export default nextConfig;
