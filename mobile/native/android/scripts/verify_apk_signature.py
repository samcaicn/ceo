#!/usr/bin/env python3
"""核对 v1 原生 APK 到底签了什么名 —— 不许是 debug key。

为什么需要
----------
"`assembleRelease` 成功（gradle 构建通过）" **不等于** release 包真的用了正式
keystore：AGP 在 `signingConfig` 缺失时会静默产出未签名包，配置指向错误时也可能
签成 debug key。后果是热更覆盖安装直接失败（INSTALL_FAILED_UPDATE_INCOMPATIBLE），
而构建日志完全看不出来 —— 只有把签名块里证书的可辨识名抠出来才暴露。

判据：APK Signing Block（magic "APK Sig Block 42"）里 v2/v3 签名所带 X.509 证书的
可辨识名。debug key 的 CN 恒为 "Android Debug"。

用法
----
    python3 scripts/verify_apk_signature.py <apk> [<apk> ...]

退出码：0 = 有签名且非 debug；1 = 没签名 / 是 debug key / 解析失败。
"""

from __future__ import annotations

import re
import struct
import sys
import zipfile
from pathlib import Path

MAGIC = b"APK Sig Block 42"
DEBUG_MARK = b"Android Debug"

# v2 / v3 / v3.1 签名块 ID
SCHEME_IDS = {
    0x7109871A: "v2",
    0xF05368C0: "v3",
    0x1B93AD61: "v3.1",
}


def signing_block(data: bytes) -> bytes | None:
    """返回 APK Signing Block 的字节（找不到返回 None）。"""
    magic_at = data.rfind(MAGIC)
    if magic_at < 0:
        return None
    size = struct.unpack_from("<Q", data, magic_at - 8)[0]
    start = magic_at + 8 - size
    if start < 0 or start + size > len(data):
        return None
    return data[start : start + size]


def schemes(block: bytes) -> list[tuple[str, bytes]]:
    """拆出 [(scheme 名, 值)]。"""
    out: list[tuple[str, bytes]] = []
    off, end = 8, len(block) - 24
    while off + 12 <= end:
        pair_len = struct.unpack_from("<Q", block, off)[0]
        if pair_len < 12 or off + pair_len > end:
            break
        sid = struct.unpack_from("<I", block, off + 8)[0]
        if sid in SCHEME_IDS:
            out.append((SCHEME_IDS[sid], block[off + 12 : off + pair_len]))
        off += pair_len
    return out


def readable(raw: bytes) -> list[str]:
    """证书 DER 里唯一不用解码就能看的部分：可辨识名的字符串。"""
    return [s.decode("ascii", "ignore") for s in re.findall(rb"[ -~]{5,}", raw)]


def check(apk: Path) -> bool:
    print(f"── {apk.name} ({apk.stat().st_size / 1024 / 1024:.1f} MiB)")
    data = apk.read_bytes()

    block = signing_block(data)
    found = schemes(block) if block else []

    if not found:
        # 退化到 v1（JAR）签名：META-INF/*.RSA
        with zipfile.ZipFile(apk) as z:
            jar = [n for n in z.namelist() if n.upper().endswith((".RSA", ".DSA", ".EC"))]
        if not jar:
            print("  ✗ 既没有 APK Signing Block 也没有 META-INF/*.RSA —— 这是个未签名包")
            return False
        print(f"  · 仅 v1(JAR) 签名：{jar}")
        print("  ✗ 未做 v2/v3 签名，Android 11+ 上装不上")
        return False

    ok = True
    for name, raw in found:
        strings = readable(raw)
        if DEBUG_MARK in raw:
            print(f"  ✗ {name} 签名用的是 **Android Debug** key（CN=Android Debug）")
            print(f"    证书信息：{[s for s in strings if len(s) > 3][:8]}")
            ok = False
        else:
            print(f"  ✓ {name} 签名非 debug key")
            print(f"    证书信息：{[s for s in strings if len(s) > 3][:8]}")
    return ok


def main() -> None:
    if len(sys.argv) < 2:
        print(f"用法: {sys.argv[0]} <apk> [<apk> ...]", file=sys.stderr)
        raise SystemExit(1)

    ok = all(check(Path(a)) for a in sys.argv[1:])
    if not ok:
        print(
            "\n✗ 签名不合要求。\n"
            "  若报 debug key / 未签名：确认 build.gradle.kts 的 release signingConfig "
            "指向了 jev，且 scripts/build-signed-release.sh 已注入 SIGNING_* 变量。",
            file=sys.stderr,
        )
        raise SystemExit(1)
    print("\n✓ 所有 APK 均已用正式 keystore 签名")


if __name__ == "__main__":
    main()
