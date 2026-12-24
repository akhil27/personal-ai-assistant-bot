import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@chat-adapter/gchat",
    "@chat-adapter/state-redis",
    "@chat-adapter/state-memory",
    "chat",
  ],
};

export default nextConfig;
