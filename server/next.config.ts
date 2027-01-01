import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  redirects: async () => [{ source: "/calendar", destination: "/", permanent: false }],
};

export default nextConfig;
