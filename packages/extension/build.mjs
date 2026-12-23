import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 'dist');

async function build() {
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: {
      background: path.join(__dirname, 'src', 'background.ts'),
      popup: path.join(__dirname, 'src', 'popup.ts'),
    },
    bundle: true,
    outdir: outDir,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120'],
    sourcemap: true,
    logLevel: 'info',
  });

  await esbuild.build({
    entryPoints: {
      'content-script': path.join(__dirname, 'src', 'content-script.ts'),
    },
    bundle: true,
    outdir: outDir,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120'],
    sourcemap: true,
    logLevel: 'info',
  });

  for (const staticFile of ['manifest.json', 'popup.html', 'popup.css']) {
    await fs.copyFile(
      path.join(__dirname, 'public', staticFile),
      path.join(outDir, staticFile)
    );
  }

  const publicIcons = path.join(__dirname, 'public', 'icons');
  const distIcons = path.join(outDir, 'icons');
  await fs.mkdir(distIcons, { recursive: true });
  const iconFiles = await fs.readdir(publicIcons);
  for (const file of iconFiles) {
    await fs.copyFile(path.join(publicIcons, file), path.join(distIcons, file));
  }
}

build().catch((error) => {
  console.error(error);
  process.exit(1);
});
