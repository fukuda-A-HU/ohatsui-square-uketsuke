#!/bin/sh
# サンプル注文の画像を R2（print-form-images）に入れる／消す。キーは SAMPLE-… だけ。
#   sh samples/put_images.sh --remote            画像を作って本番の R2 に入れる
#   sh samples/put_images.sh --remote --delete   本番の R2 から消す
#   --remote を --local にするとローカル（wrangler dev）の R2
set -eu
cd "$(dirname "$0")/.."
WHERE=--local; DELETE=0
for a in "$@"; do
  case "$a" in --remote) WHERE=--remote ;; --local) WHERE=--local ;; --delete) DELETE=1 ;; *) echo "不明な引数: $a" >&2; exit 1 ;; esac
done
KEYS=$(python3 -I -B -c 'import sys; sys.path.insert(0, "samples"); import make_images; print("\n".join(k for k, *_ in make_images.IMAGES))')
if [ "$DELETE" = 1 ]; then
  for k in $KEYS; do npx wrangler r2 object delete "print-form-images/$k" $WHERE; done
  exit 0
fi
TMP=$(mktemp -d)
python3 -I samples/make_images.py "$TMP" >/dev/null
for k in $KEYS; do
  npx wrangler r2 object put "print-form-images/$k" --file "$TMP/$k.png" --content-type image/png $WHERE
done
rm -rf "$TMP"
