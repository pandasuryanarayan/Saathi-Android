#!/usr/bin/env python3
"""Recompress an APK's deflated entries with zopfli.

Gradle/AGP compresses with zlib; zopfli produces smaller deflate streams that Android
inflates exactly the same way, so this only changes size, never behaviour. Stored
entries (resources.arsc, PNGs) are left stored so alignment stays valid.

Usage: shrink_apk.py <in.apk> <out.apk>
The output is unsigned and unaligned; zipalign + apksigner must run afterwards.
"""
import os
import struct
import sys
import zipfile
import zlib

from zopfli import zlib as zopfli_zlib


def dos(dt):
    y, mo, d, h, mi, s = dt
    return ((h << 11) | (mi << 5) | (s // 2), ((y - 1980) << 9) | (mo << 5) | d)


def main(src, dst):
    zin = zipfile.ZipFile(src)
    entries = []
    for it in zin.infolist():
        entries.append(dict(name=it.filename, data=zin.read(it.filename),
                            method=it.compress_type, date_time=it.date_time,
                            external_attr=it.external_attr or 0x81A40000))
    zin.close()

    saved = 0
    with open(dst, 'wb') as f:
        central, offset = [], 0
        for e in entries:
            name = e['name'].encode('utf-8')
            data = e['data']
            crc = zlib.crc32(data) & 0xffffffff
            if e['method'] == zipfile.ZIP_DEFLATED:
                wrapped = zopfli_zlib.compress(data, numiterations=15)
                comp = wrapped[2:-4]                      # strip zlib header + adler32
                assert zlib.decompress(comp, -15) == data, 'round-trip failed for ' + e['name']
                method = 8
            else:
                comp, method = data, 0
            saved += len(data) - len(comp) if method == 8 else 0
            t, dd = dos(e['date_time'])
            lh = struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, method, t, dd, crc,
                             len(comp), len(data), len(name), 0)
            f.write(lh); f.write(name); f.write(comp)
            central.append(struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, (3 << 8) | 20, 20,
                                       0, method, t, dd, crc, len(comp), len(data),
                                       len(name), 0, 0, 0, 0, e['external_attr'], offset) + name)
            offset += len(lh) + len(name) + len(comp)
        cd_start = offset
        for c in central:
            f.write(c)
        f.write(struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(entries), len(entries),
                            sum(len(c) for c in central), cd_start, 0))

    print('%s: %d bytes -> %s: %d bytes (%d entries)'
          % (src, os.path.getsize(src), dst, os.path.getsize(dst), len(entries)))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('usage: shrink_apk.py <in.apk> <out.apk>')
    main(sys.argv[1], sys.argv[2])
