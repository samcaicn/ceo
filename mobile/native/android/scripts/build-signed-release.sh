#!/usr/bin/env bash
# 构建 v1 原生（mobile/native/android）正式签名 release APK，并证明它不是 debug key。
#
# 为什么单独一个脚本
# ------------------
# 热更覆盖安装要求新包与已装包同证书；一旦 release 签成 debug key（或 CI 每次自造
# keystore），用户端会报 INSTALL_FAILED_UPDATE_INCOMPATIBLE。这里把「解码密钥 →
# keytool 校验 → 探测 alias/key password → 注入 SIGNING_* → assembleRelease →
# 验签」收敛成一处，mobile-ci.yml 与 mobile-release.yml 都只调它，避免两条流水线
# 各写一套而漂移（v2 曾真实踩过「构建绿了但签错 key」的坑）。
#
# 输入（环境变量；CI 从 secrets 注入）：
#   KEYSTORE_BASE64      base64 编码的 keystore（必需）
#   KEYSTORE_PASSWORD    store password（必需）
#   KEY_ALIAS            key alias（可缺省：取 keystore 里第一个 PrivateKeyEntry）
#   KEY_PASSWORD         key password（可缺省：回退 store password）
#   KEYSTORE_TYPE        PKCS12 / JKS（可缺省：交给 build.gradle.kts 按扩展名推断）
#   EXTRA_GRADLE_ARGS    可选附加 gradle 参数（如 --offline）
#
# 产物：app/build/outputs/apk/release/app-release.apk（已验签，非 debug key）
set -euo pipefail

cd "$(dirname "$0")/.." # android 工程根

: "${KEYSTORE_BASE64:?需要 KEYSTORE_BASE64（base64 编码的 keystore）}"
: "${KEYSTORE_PASSWORD:?需要 KEYSTORE_PASSWORD}"

WORK_DIR="${TMPDIR:-/tmp}/ceobuddy-v1-signing"
mkdir -p "$WORK_DIR"
STORE_FILE="$WORK_DIR/release.keystore"

echo "$KEYSTORE_BASE64" | base64 -d >"$STORE_FILE"
[ -s "$STORE_FILE" ] || { echo "::error::keystore 解码为空"; exit 1; }

echo "── keytool -list 校验 keystore"
keytool -list -keystore "$STORE_FILE" -storepass "$KEYSTORE_PASSWORD" \
  >"$WORK_DIR/keystore.txt" 2>&1 ||
  {
    echo "::error::keystore 打不开（store password 不对，或 secret 不是合法 keystore）："
    cat "$WORK_DIR/keystore.txt"
    exit 1
  }

alias_name="${KEY_ALIAS:-}"
if [ -z "$alias_name" ]; then
  alias_name="$(awk -F', ' '/PrivateKeyEntry/{print $1; exit}' "$WORK_DIR/keystore.txt")"
fi
[ -n "$alias_name" ] ||
  { echo "::error::keystore 里没有 PrivateKeyEntry，且未提供 KEY_ALIAS"; exit 1; }

# keytool -list 只验 store password，不验 key password；而 `keytool -keypasswd`
# 对 PKCS12 会直接抛 UnsupportedOperationException。改用 jarsigner 在一个临时 jar
# 上试签：能签成功即证明该 keypass 能打开这个 alias（不改动原 keystore）。
JAR_BIN="${JAVA_HOME:+$JAVA_HOME/bin/}jar"
JARSIGNER_BIN="${JAVA_HOME:+$JAVA_HOME/bin/}jarsigner"
mkdir -p "$WORK_DIR/jarstage"
printf 'probe\n' >"$WORK_DIR/jarstage/probe.txt"
"$JAR_BIN" --create --file "$WORK_DIR/probe-base.jar" -C "$WORK_DIR/jarstage" . \
  >/dev/null 2>&1 || { echo "::error::无法创建探测用 jar（jar 工具不可用？）"; exit 1; }

probe_keypass() {
  cp "$WORK_DIR/probe-base.jar" "$WORK_DIR/probe.jar"
  "$JARSIGNER_BIN" -keystore "$STORE_FILE" -storepass "$KEYSTORE_PASSWORD" \
    -keypass "$1" "$WORK_DIR/probe.jar" "$alias_name" >/dev/null 2>&1
}

key_pass="${KEY_PASSWORD:-}"
if [ -n "$key_pass" ] && probe_keypass "$key_pass"; then
  echo "   key password：使用 KEY_PASSWORD"
elif probe_keypass "$KEYSTORE_PASSWORD"; then
  key_pass="$KEYSTORE_PASSWORD"
  echo "   key password：与 store password 相同"
else
  echo "::error::key password 无法验证（KEY_PASSWORD 与 store password 都打不开 alias '$alias_name'）"
  exit 1
fi

export SIGNING_STORE_FILE="$STORE_FILE"
export SIGNING_STORE_PASSWORD="$KEYSTORE_PASSWORD"
export SIGNING_KEY_ALIAS="$alias_name"
export SIGNING_KEY_PASSWORD="$key_pass"
if [ -n "${KEYSTORE_TYPE:-}" ]; then
  export SIGNING_STORE_TYPE="$KEYSTORE_TYPE"
fi

echo "── ./gradlew assembleRelease（alias=$alias_name, storeType=${SIGNING_STORE_TYPE:-auto}）"
# shellcheck disable=SC2086
./gradlew assembleRelease --no-daemon ${EXTRA_GRADLE_ARGS:-}

APK="app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] ||
  { echo "::error::assembleRelease 未产出 $APK（缺少 SIGNING_* 时会只有 app-release-unsigned.apk）"; exit 1; }

echo "── 验证签名不是 Android Debug key"
python3 scripts/verify_apk_signature.py "$APK"

echo "✓ 正式签名包：$APK"
