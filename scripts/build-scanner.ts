import { cpSync, mkdirSync } from 'node:fs';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

mkdirSync('public/s', { recursive: true });
cpSync('src/scanner/index.html', 'public/s/index.html');

const options: esbuild.BuildOptions = {
  entryPoints: { app: 'src/scanner/main.ts', styles: 'src/scanner/styles.css' },
  outdir: 'public/assets/scanner',
  entryNames: '[name]',
  bundle: true,
  format: 'iife',
  target: ['es2017'],
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('Watching src/scanner for changes...');
} else {
  await esbuild.build(options);
  console.log('Built scanner client into public/');
}
