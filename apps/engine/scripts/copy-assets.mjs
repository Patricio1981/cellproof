// Copies non-TypeScript runtime assets into dist/ after `tsc`.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "dist"), { recursive: true });
copyFileSync(join(root, "src", "sandbox-worker.mjs"), join(root, "dist", "sandbox-worker.mjs"));
console.log("copied src/sandbox-worker.mjs -> dist/sandbox-worker.mjs");
