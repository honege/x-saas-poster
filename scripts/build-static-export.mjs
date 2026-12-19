/**
 * Builds the Xserver static frontend bundle (`out/`) via Next.js `output: 'export'`.
 *
 * Temporarily parks `src/app/api` and `src/middleware.ts` outside `src/` during the static
 * export build (since Xserver Apache serves `/api/*` via PHP 8.3 and Next.js `output: 'export'`
 * disallows Route Handlers / Middleware), and ALWAYS restores them in `finally`.
 */
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const ROOT = process.cwd();
const API_SRC = path.join(ROOT, "src", "app", "api");
const MW_SRC = path.join(ROOT, "src", "middleware.ts");
const PARK_DIR = path.join(ROOT, ".static-export-park");
const API_PARK = path.join(PARK_DIR, "api");
const MW_PARK = path.join(PARK_DIR, "middleware.ts");
const NEXT_TYPES_DIR = path.join(ROOT, ".next");

function safeRename(from, to) {
  if (fs.existsSync(from)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  }
}

// Recover if a prior interrupted run left parked files
if (fs.existsSync(API_PARK) && !fs.existsSync(API_SRC)) {
  safeRename(API_PARK, API_SRC);
}
if (fs.existsSync(MW_PARK) && !fs.existsSync(MW_SRC)) {
  safeRename(MW_PARK, MW_SRC);
}

try {
  fs.mkdirSync(PARK_DIR, { recursive: true });
  safeRename(API_SRC, API_PARK);
  safeRename(MW_SRC, MW_PARK);

  // Clean stale `.next` so removed route types don't linger
  if (fs.existsSync(NEXT_TYPES_DIR)) {
    fs.rmSync(NEXT_TYPES_DIR, { recursive: true, force: true });
  }

  console.log("[build-static-export] Building Next.js static export into out/ ...");
  execSync("npx next build", {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      XDRIVER_STATIC_EXPORT: "1",
    },
  });
  console.log("[build-static-export] Static export completed cleanly into out/");
} finally {
  safeRename(API_PARK, API_SRC);
  safeRename(MW_PARK, MW_SRC);
  if (fs.existsSync(PARK_DIR)) {
    try {
      fs.rmSync(PARK_DIR, { recursive: true, force: true });
    } catch {}
  }
}
