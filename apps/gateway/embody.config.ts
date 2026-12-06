import { definePlugin, z } from "@embody/core";
import { defineApp } from "@embody/host";

export default defineApp({
  appId: "gateway",
  version: "0.1.0",
  plugins: [definePlugin({
    id: "app",
    version: "0.1.0",
    actions: { ping: { input: z.object({}), handler: () => ({ ok: true }) } },
  })],
});
