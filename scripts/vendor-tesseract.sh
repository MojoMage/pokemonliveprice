#!/usr/bin/env bash
# Copies the Tesseract.js OCR engine (Apache-2.0) into vendor/tesseract so the
# scanner has no third-party CDN dependency at runtime. Runs in CI.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/tesseract"
WORK="$(mktemp -d)"
TESS_VERSION="${TESS_VERSION:-5.1.1}"

cd "$WORK"
npm init -y >/dev/null
npm install --no-audit --no-fund "tesseract.js@${TESS_VERSION}" "@tesseract.js-data/eng" >/dev/null

mkdir -p "$DEST/lang"
cp node_modules/tesseract.js/dist/tesseract.min.js "$DEST/"
cp node_modules/tesseract.js/dist/worker.min.js "$DEST/"
cp node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js "$DEST/"
cp node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js "$DEST/"
LANG_FILE="$(find node_modules/@tesseract.js-data/eng -path '*4.0.0_best_int*' -name 'eng.traineddata.gz' | head -1)"
if [ -z "$LANG_FILE" ]; then
  echo "eng.traineddata.gz not found; package layout:" >&2
  find node_modules/@tesseract.js-data/eng -maxdepth 2 >&2
  exit 1
fi
cp "$LANG_FILE" "$DEST/lang/eng.traineddata.gz"
cp node_modules/tesseract.js/LICENSE.md "$DEST/LICENSE-tesseract.js.md" 2>/dev/null || true
node -e "
const v = (n) => require('$WORK/node_modules/' + n + '/package.json').version;
require('fs').writeFileSync('$DEST/VERSIONS.json', JSON.stringify({
  'tesseract.js': v('tesseract.js'), 'tesseract.js-core': v('tesseract.js-core'), '@tesseract.js-data/eng': v('@tesseract.js-data/eng')
}, null, 2) + '\n');
"
ls -la "$DEST" "$DEST/lang"
