// Standalone client build for the public deployment.
//
// This mirrors the canonical Bun.build configuration the game was
// built with inside Muse (same entrypoint, production mode, asset
// naming, Tailwind plugin, and the imported-asset URL re-prefixing),
// minus the Muse artifact publishing pipeline — this package deploys
// to Render instead. Run from the package root: `bun ./client/build.mjs`.

import { cp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const ENTRY = "./client/index.html";
const OUTDIR = "./client/dist";
const PDFJS_ASSET_ROOT = "./assets/pdfjs/";

await rm(OUTDIR, { force: true, recursive: true });

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(31),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("client build failed; see logged diagnostics");
}

// Bun writes imported assets under assets/ but emits bare `./<file>`
// URLs for them; re-prefix so the browser requests the real path.
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
let needsPdfjsAssets = false;
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  needsPdfjsAssets ||= text.includes(PDFJS_ASSET_ROOT);
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}
if (needsPdfjsAssets) {
  await cp(
    join("node_modules", "@hatch", "space-sdk", "dist", "pdfjs-assets"),
    join(OUTDIR, "assets", "pdfjs"),
    { recursive: true },
  );
}
console.log(`Client built to ${OUTDIR}`);
