"""ゆるくる工房さん向けページの画面確認用サンプル画像を作る（標準ライブラリだけ）。
使い方: python3 -I samples/make_images.py <出力フォルダ>
SAMPLE-M1-F.png など、R2 のキーと同じ名前の PNG を書き出す"""
import struct, sys, zlib, os

FONT = {  # 5x7
    'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
    'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
    'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
    'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
    'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
    '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
    ' ': ['00000'] * 7,
}

def png(path, w, h, bg, lines):
    px = [[bg] * w for _ in range(h)]
    # 斜めの縞（見本らしく）
    for y in range(h):
        for x in range(w):
            if (x + y) // 40 % 2 == 0:
                px[y][x] = tuple(min(255, c + 18) for c in bg)
    total_h = 0
    blocks = []
    for text, scale in lines:
        tw = len(text) * 6 * scale - scale
        blocks.append((text, scale, tw))
        total_h += 9 * scale
    y0 = (h - total_h) // 2
    for text, scale, tw in blocks:
        x0 = (w - tw) // 2
        for i, ch in enumerate(text):
            for gy, row in enumerate(FONT[ch]):
                for gx, bit in enumerate(row):
                    if bit == '1':
                        for yy in range(scale):
                            for xx in range(scale):
                                px[y0 + gy * scale + yy][x0 + (i * 6 + gx) * scale + xx] = (255, 255, 255)
        y0 += 9 * scale
    raw = b''.join(b'\x00' + b''.join(bytes(c) for c in row) for row in px)
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

# (キー, 幅, 高さ, 背景色)。むにゅっとの画像は受付と同じ 1400×1100px、参考画像は 800×800px
IMAGES = [
    ('SAMPLE-M1-F', 1400, 1100, (236, 120, 150)), ('SAMPLE-M1-R1', 800, 800, (120, 170, 220)), ('SAMPLE-M1-R2', 800, 800, (150, 200, 120)),
    ('SAMPLE-M2-F', 1400, 1100, (240, 170, 90)),
    ('SAMPLE-M3-F', 1400, 1100, (140, 120, 210)), ('SAMPLE-M3-R1', 800, 800, (220, 140, 110)),
    ('SAMPLE-B1-R1', 800, 800, (60, 80, 140)),
    ('SAMPLE-B2-R1', 800, 800, (190, 160, 120)), ('SAMPLE-B2-R2', 800, 800, (110, 150, 140)), ('SAMPLE-B2-R3', 800, 800, (170, 110, 160)),
    ('SAMPLE-B3-R1', 800, 800, (90, 150, 190)), ('SAMPLE-B3-R2', 800, 800, (200, 120, 120)),
]

if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for key, w, h, bg in IMAGES:
        png(os.path.join(out, key + '.png'), w, h, bg, [('SAMPLE', w // 60), (key[len('SAMPLE-'):], w // 110)])
        print(key)
