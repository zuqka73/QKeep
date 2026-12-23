import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const outputHtmlPath = resolve(repoRoot, 'dist/QKeep_Heir_Claim_Tool.html')

async function buildSingleFileHeirTool() {
  const result = await build({
    configFile: false,
    root: repoRoot,
    base: './',
    logLevel: 'warn',
    resolve: {
      alias: {
        '@': resolve(repoRoot, 'src'),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      write: false,
      minify: true,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: {
        input: resolve(repoRoot, 'heir.html'),
        output: {
          inlineDynamicImports: true,
          format: 'es',
        },
      },
    },
  })

  const bundleOutputs = Array.isArray(result)
    ? result.flatMap((r) => ('output' in r ? r.output : []))
    : 'output' in result
      ? result.output
      : []

  const htmlAsset = bundleOutputs.find(
    (item) => item.type === 'asset' && item.fileName.endsWith('heir.html'),
  )
  if (!htmlAsset || htmlAsset.type !== 'asset') {
    throw new Error('Failed to locate heir.html asset in standalone Vite build output')
  }

  const cssChunks = bundleOutputs
    .filter((item) => item.type === 'asset' && item.fileName.endsWith('.css'))
    .map((item) =>
      typeof item.source === 'string'
        ? item.source
        : Buffer.from(item.source).toString('utf8'),
    )

  const jsChunks = bundleOutputs.filter(
    (item) => item.type === 'chunk' && item.isEntry,
  )
  if (jsChunks.length !== 1 || jsChunks[0].type !== 'chunk') {
    throw new Error(`Expected exactly 1 entry JS chunk for heir.html, got ${jsChunks.length}`)
  }

  let html =
    typeof htmlAsset.source === 'string'
      ? htmlAsset.source
      : Buffer.from(htmlAsset.source).toString('utf8')

  const safeCss = cssChunks.join('\n').replace(/<\/style/gi, '<\\/style')
  const safeJs = jsChunks[0].code.replace(/<\/script/gi, '<\\/script')

  // Remove external stylesheet <link> tags emitted by Vite and inject inline <style>
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>\s*/gi, () => '')
  if (safeCss.length > 0) {
    html = html.replace(/<\/head>/i, () => `  <style>\n${safeCss}\n  </style>\n  </head>`)
  }

  // Replace external entry <script type="module" ... src="..."></script> with inline module script.
  // Always use a function replacer so '$' sequences in minified JS are never interpreted.
  const scriptTagRegex = /<script\b[^>]*type=["']module["'][^>]*src=["'][^"']+["'][^>]*><\/script>/i
  if (!scriptTagRegex.test(html)) {
    throw new Error('Expected <script type="module" src="..."> tag in generated heir.html')
  }
  html = html.replace(scriptTagRegex, () => `<script type="module">\n${safeJs}\n</script>`)

  // Strip any modulepreload link hints if emitted
  html = html.replace(/<link\b[^>]*rel=["']modulepreload["'][^>]*>\s*/gi, () => '')

  // Self-containment assertions
  if (/<script\b[^>]*\bsrc=/i.test(html)) {
    throw new Error('Single-file assertion failed: external <script src="..."> remains in HTML')
  }
  if (/<link\b[^>]*rel=["']stylesheet["']/i.test(html)) {
    throw new Error('Single-file assertion failed: external stylesheet <link> remains in HTML')
  }
  const closingScriptMatches = html.match(/<\/script>/gi) ?? []
  if (closingScriptMatches.length !== 1) {
    throw new Error(
      `Single-file assertion failed: expected exactly 1 </script> tag, found ${closingScriptMatches.length}`,
    )
  }

  mkdirSync(dirname(outputHtmlPath), { recursive: true })
  writeFileSync(outputHtmlPath, html, 'utf8')

  const rawBytes = Buffer.byteLength(html, 'utf8')
  const gzBytes = gzipSync(Buffer.from(html, 'utf8')).byteLength
  console.log(
    `dist/QKeep_Heir_Claim_Tool.html      ${(rawBytes / 1024).toFixed(2)} kB │ gzip: ${(gzBytes / 1024).toFixed(2)} kB (single-file standalone)`,
  )
}

await buildSingleFileHeirTool()
