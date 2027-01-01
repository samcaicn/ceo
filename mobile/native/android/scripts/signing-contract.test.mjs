/**
 * 「不同签名」契约守护（源码锚点测试，无 SDK / 密钥 / 网络也能跑）。
 *
 * 背景：v2 曾真实发生过「CI 构建全绿，但 release 签的是 debug key / 每次自造 keystore」，
 * 结果是覆盖安装报 INSTALL_FAILED_UPDATE_INCOMPATIBLE。v1 原生把签名拆成两套后，
 * 用本测试钉住三条不变量，任何改动都必须显式维护它们：
 *   1. release 只挂正式 keystore（jev），且 storeType 允许显式覆盖；
 *   2. PR 侧 CI 同时产出 debug 包与（有密钥时的）正式签名 release 包；
 *   3. 发布流水线只接受正式签名包，绝不把 debug 包装进热更 feed。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 本文件位于 <repo>/mobile/native/android/scripts，仓库根要向上四级。
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..", "..");
const read = (...segments) => readFileSync(path.join(repoRoot, ...segments), "utf8");
const readLocal = (...segments) => readFileSync(path.join(here, ...segments), "utf8");

const gradle = read("mobile", "native", "android", "app", "build.gradle.kts");
const ciYml = read(".github", "workflows", "mobile-ci.yml");
const releaseYml = read(".github", "workflows", "mobile-release.yml");
const buildScript = readLocal("build-signed-release.sh");
const verifyScript = readLocal("verify_apk_signature.py");

test("build.gradle.kts：release 挂 jev 正式签名，且 storeType 可覆盖", () => {
  assert.match(gradle, /signingConfigs\.create\("jev"\)/, "缺少 jev 正式签名配置");
  assert.match(
    gradle,
    /signingConfig\s*=\s*signingConfigs\.findByName\("jev"\)/,
    "release 必须显式挂 jev；缺签名时静默出 unsigned 包是事故起点",
  );
  assert.ok(
    gradle.includes("SIGNING_STORE_TYPE"),
    "storeType 必须支持 SIGNING_STORE_TYPE 覆盖（keystore 扩展名不等于真实格式）",
  );
});

test("build-signed-release.sh：前置校验 + 注入 + assembleRelease + 验签缺一不可", () => {
  assert.match(buildScript, /KEYSTORE_BASE64:\?/, "缺少 KEYSTORE_BASE64 前置断言");
  assert.match(buildScript, /keytool -list/, "缺少 keystore 可打开性校验");
  assert.match(buildScript, /assembleRelease/, "没有构建 release");
  assert.match(
    buildScript,
    /verify_apk_signature\.py/,
    "构建后必须验签——构建成功不等于签对了 key",
  );
});

test("verify_apk_signature.py：判据必须锚定 Android Debug 标记", () => {
  assert.ok(verifyScript.includes("Android Debug"), "验签脚本必须能识别 debug key");
});

test("mobile-ci.yml：debug 与正式签名双通路并存，且 release 受密钥门控", () => {
  assert.match(ciYml, /scripts\/build-signed-release\.sh/, "CI 未接入统一签名脚本");
  assert.match(
    ciYml,
    /if: env\.HAS_V1_KEYSTORE == 'true'/,
    "release 构建必须由 HAS_V1_KEYSTORE 门控（无密钥时 PR 仍可只有 debug 包）",
  );
  assert.match(ciYml, /ceobuddy-native-release/, "缺少正式签名产物名");
  assert.match(ciYml, /ANDROID_KEYSTORE_BASE64/, "未读取仓库签名 secrets");
  // debug 产物仍在（功能验证用途）。
  assert.match(ciYml, /ceobuddy-native-debug/, "不能把 debug 包从 PR 产物里拿掉");
});

test("mobile-release.yml：只接受正式签名包，禁止 debug 包进 feed", () => {
  assert.match(releaseYml, /scripts\/build-signed-release\.sh/, "发布链路未走统一签名脚本");
  assert.match(releaseYml, /app-release\.apk/, "发布物应为 app-release.apk");
  assert.ok(
    !releaseYml.includes("native-apk/app-debug.apk"),
    "发布链路引用了 debug APK —— 热更覆盖安装会因签名冲突失败",
  );
});
