import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const config: NextConfig = {
  transpilePackages: ["@curate-ai/shared"],
  // Sources import with ".js" (Node ESM style); resolve them to the .ts files.
  webpack(c) {
    c.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return c;
  },
};
export default config;

void initOpenNextCloudflareForDev();
