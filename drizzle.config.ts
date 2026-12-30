import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/lib/auth/schema.ts", "./src/lib/sync/schema.ts"],
  out: "./drizzle",
  breakpoints: false,
});
