import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // public/demo.wasm is read with fs at runtime from lib/blood.ts; nothing
  // needs to be bundled or transpiled for the WASM module itself.
};

export default nextConfig;
