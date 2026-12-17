#!/usr/bin/env python3
"""纯 Python 的极简 zipalign + resources.arsc 不压缩处理。

Termux 源里没有 Android SDK 的 zipalign（且官方二进制是 x86_64），
这里用 Python 重新写 zip：把 resources.arsc 存为 STORED，
并让所有 STORED 条目的数据起始偏移 4 字节对齐（zipalign 4）。
"""
import struct
import sys
import zipfile

ALIGN = 4


def align_apk(src: str, dst: str) -> None:
    zin = zipfile.ZipFile(src, "r")
    with open(dst, "wb") as fout:
        zf = zipfile.ZipFile(fout, "w")
        for info in zin.infolist():
            data = zin.read(info.filename)
            name = info.filename
            stored = info.compress_type == zipfile.ZIP_STORED or name == "resources.arsc"
            zi = zipfile.ZipInfo(name, date_time=info.date_time)
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            if stored:
                zi.compress_type = zipfile.ZIP_STORED
                off = fout.tell()
                name_len = len(name.encode("utf-8"))
                # extra field: id(2) + size(2) + align(2) + padding(pad)
                base = off + 30 + name_len + 6
                pad = (ALIGN - (base % ALIGN)) % ALIGN
                zi.extra = struct.pack("<HHH", 0xD935, 2 + pad, ALIGN) + b"\x00" * pad
                zf.writestr(zi, data)
            else:
                zi.compress_type = zipfile.ZIP_DEFLATED
                zf.writestr(zi, data)
        zf.close()
    zin.close()


def verify(apk: str) -> bool:
    ok = True
    with open(apk, "rb") as f:
        with zipfile.ZipFile(apk, "r") as zf:
            for info in zf.infolist():
                # local file header
                f.seek(info.header_offset)
                hdr = f.read(30)
                if hdr[:4] != b"PK\x03\x04":
                    print("bad local header:", info.filename)
                    ok = False
                    continue
                _, _, flags, method, _, _, _, _, _, name_len, extra_len = struct.unpack(
                    "<IHHHHHIIIHH", hdr)
                data_off = info.header_offset + 30 + name_len + extra_len
                if info.filename == "resources.arsc" and method != 0:
                    print("resources.arsc is compressed!")
                    ok = False
                if method == 0 and data_off % ALIGN != 0:
                    print("not aligned:", info.filename, data_off)
                    ok = False
    return ok


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("usage: zipalign.py in.apk out.apk")
        sys.exit(2)
    align_apk(sys.argv[1], sys.argv[2])
    if not verify(sys.argv[2]):
        print("zipalign verify FAILED")
        sys.exit(1)
    print("zipalign ok:", sys.argv[2])
