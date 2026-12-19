import type { NextConfig } from "next";

const isStaticExport = process.env.XDRIVER_STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  ...(isStaticExport
    ? {
        output: "export",
        trailingSlash: true,
        images: {
          unoptimized: true,
        },
      }
    : {}),
  typescript: {
    ignoreBuildErrors: true,
  },
};

export default nextConfig;
