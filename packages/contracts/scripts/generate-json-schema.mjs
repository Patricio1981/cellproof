// Regenerates schemas/contracts.schema.json from the compiled Zod schemas.
// Usage: pnpm --filter @cellproof/contracts schema  (builds first)
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serializeContractsJsonSchema } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(here, "../schemas/contracts.schema.json");

await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, serializeContractsJsonSchema(), "utf8");
console.log(`Wrote ${outFile}`);
