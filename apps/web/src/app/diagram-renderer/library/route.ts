import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-static";

export async function GET() {
  const bundle = await readFile(
    /* turbopackIgnore: true */ join(
      process.cwd(),
      "node_modules/mermaid/dist/mermaid.min.js",
    ),
    "utf8",
  );
  return new Response(bundle, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
