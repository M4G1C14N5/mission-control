import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  redirects: async () => [
    { source: "/calendar", destination: "/", permanent: false },
    // Notifications and alerts are in the board's activity log.
    { source: "/alerts", destination: "/", permanent: false },
  ],
};

export default nextConfig;
