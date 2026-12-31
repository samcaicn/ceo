#!/usr/bin/env node
/**
 * CEOBuddy Android 统一热更 feed 发布器（契约见 mobile/hotupdate/README.md）。
 *
 * 做的事：把一个 APK 集（按 ABI）挂进站点目录的 android/ 树下，重算 sha256，
 * 生成 manifest.json 并签出 manifest.sig。签名对象 = SHA-256(manifest.json 字节)，
 * 与 WeAuto 更新签名同构（纯 Ed25519，消息就是这 32 字节摘要）。
 *
 * 用法（Node ≥18 / Bun 均可，零依赖）：
 *   node mobile/hotupdate/publish.mjs --app ceobuddy-v2 --version 2.1.0 \
 *     --apk arm64-v8a=build/app-arm64-v8a-release.apk \
 *     --min-version 2.0.0 --changelog "…" \
 *     --base-url https://ceobuddy-updates.pages.dev/android \
 *     --out dist/update-site
 *
 * 自检（不需要私钥，CI 可用作闸门）：
 *   node mobile/hotupdate/publish.mjs --check --out dist/update-site
 *
 * 安全约定：私钥只从 --key-file / $CEOBUDDY_ANDROID_FEED_SIGN_KEY 读；
 * --key-hex 仅供临时调试（会进 shell 历史），仓库里不存任何密钥。
 */

import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

export const FEED_ID = 'ceobuddy-android';

/**
 * 验签公钥（32 字节 hex）。与 WeAuto UPDATER_VERIFY_KEY 同源，
 * 两端硬编码的就是这一个值；轮换密钥时必须同步改：
 *   mobile/native/android/.../update/FeedSignature.kt
 *   mobile-v2/flutter/lib/android_feed.dart
 */
export const DEFAULT_VERIFY_KEY_HEX =
  '51a16ab8efa4ca55173e739140150ca7daf70d95f0122e7925a7500ba4163393';

/** Ed25519 私钥 PKCS#8 DER 前缀（RFC 8410）：后面直接接 32 字节种子。 */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function privateKeyFromSeedHex(seedHex) {
  const seed = Buffer.from(String(seedHex).trim(), 'hex');
  if (seed.length !== 32) throw new Error(`Ed25519 种子必须是 32 字节 hex，实际 ${seed.length}`);
  return createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

/** SPKI 公钥的末 32 字节即原始 Ed25519 公钥。 */
export function publicKeyHexFromPrivate(privateKeyObject) {
  const spki = createPublicKey(privateKeyObject).export({format: 'der', type: 'spki'});
  return spki.subarray(spki.length - 32).toString('hex');
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 纯 Ed25519：消息 = SHA-256(manifest 字节)，返回 base64。 */
export function signManifest(manifestBytes, privateKeyObject) {
  const digest = createHash('sha256').update(manifestBytes).digest();
  return sign(null, digest, privateKeyObject).toString('base64');
}

export function verifyManifest(manifestBytes, signatureBase64, verifyKeyHex) {
  const digest = createHash('sha256').update(manifestBytes).digest();
  const pub = createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(verifyKeyHex, 'hex'),
    ]),
    format: 'der',
    type: 'spki',
  });
  return verify(null, digest, pub, Buffer.from(String(signatureBase64).trim(), 'base64'));
}

const BOOLEAN_FLAGS = new Set(['check', 'self-test', 'force']);
/** 可重复出现的开关：多次传入时累积成数组（目前只有 --apk）。 */
const REPEATABLE_FLAGS = new Set(['apk']);

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const key = (eq === -1 ? token : token.slice(0, eq)).slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      // 布尔开关：只有显式 --flag=true/false 才带值，否则视为 true。
      args[key] = eq === -1 ? 'true' : token.slice(eq + 1);
      continue;
    }
    let value = eq === -1 ? undefined : token.slice(eq + 1);
    if (value === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      value = argv[++i];
    }
    if (value === undefined) fail(`--${key} 缺少数值`);
    if (REPEATABLE_FLAGS.has(key)) {
      if (args[key] === undefined) args[key] = [value];
      else if (Array.isArray(args[key])) args[key].push(value);
      else args[key] = [args[key], value];
      continue;
    }
    args[key] = value;
  }
  return args;
}

/** --apk abi=path（可多次）；返回 [{abi, path}]。 */
function parseApks(list) {
  if (!list || list.length === 0) fail('至少给一个 --apk <abi>=<path>');
  return list.map((item) => {
    const eq = item.indexOf('=');
    if (eq <= 0) fail(`--apk 格式应为 abi=path，收到：${item}`);
    return {abi: item.slice(0, eq).trim(), path: item.slice(eq + 1)};
  });
}

function readKey(args) {
  if (args['key-file']) return readFileSync(args['key-file'], 'utf8');
  if (args['key-hex']) return args['key-hex'];
  if (process.env.CEOBUDDY_ANDROID_FEED_SIGN_KEY) {
    return process.env.CEOBUDDY_ANDROID_FEED_SIGN_KEY;
  }
  return '';
}

/** 读入已有 manifest（若有），保持另一端条目不被本次发布抹掉。 */
function loadExistingManifest(manifestPath) {
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (parsed && Array.isArray(parsed.apps)) return parsed;
  } catch {
    // 落到下面重建
  }
  return null;
}

export function buildEntry({id, packageName, version, minVersion, force, changelog, artifacts}) {
  return {
    id,
    packageName: packageName || '',
    version,
    ...(minVersion ? {minVersion} : {}),
    force: Boolean(force),
    changelog: changelog || '',
    artifacts,
  };
}

export function serializeManifest(manifest) {
  // 固定序列化：签名覆盖的是这些字节，客户端不做任何规范化。
  return JSON.stringify(manifest, null, 2) + '\n';
}

function cmdPublish(args) {
  const appIds = String(args.app || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (appIds.length === 0) fail('--app 必填（ceobuddy-v1 / ceobuddy-v2）');
  if (!['ceobuddy-v1', 'ceobuddy-v2'].includes(appIds[0])) {
    fail(`--app 只能是 ceobuddy-v1 / ceobuddy-v2，收到：${appIds[0]}`);
  }
  const id = appIds[0];
  if (!args.version) fail('--version 必填');
  if (!/^[0-9]+(\.[0-9]+){0,3}$/.test(args.version)) {
    fail(`--version 必须是点分数字串，收到：${args.version}`);
  }
  const apks = parseApks(args.apk);
  const baseUrl = (args['base-url'] || 'https://ceobuddy-updates.pages.dev/android').replace(/\/+$/, '');
  const outDir = args.out || 'dist/update-site';
  const siteDir = join(outDir, 'android');
  const apksDir = join(siteDir, 'apks');
  mkdirSync(apksDir, {recursive: true});

  const artifacts = [];
  for (const {abi, path} of apks) {
    if (!existsSync(path)) fail(`APK 不存在：${path}`);
    const bytes = readFileSync(path);
    const name = `${id}-${args.version}-${abi}.apk`;
    copyFileSync(path, join(apksDir, name));
    artifacts.push({
      abi,
      url: `${baseUrl}/apks/${name}`,
      sha256: sha256Hex(bytes),
      size: bytes.length,
    });
    console.log(`· ${name}  ${(bytes.length / 1024 / 1024).toFixed(1)} MB  ${artifacts[artifacts.length - 1].sha256}`);
  }

  const existing = loadExistingManifest(join(siteDir, 'manifest.json'));
  const apps = (existing ? existing.apps : []).filter((a) => a.id !== id);
  apps.push(
    buildEntry({
      id,
      packageName: String(args['package-name'] || ''),
      version: args.version,
      minVersion: args['min-version'],
      force: String(args.force).toLowerCase() === 'true',
      changelog: args.changelog || '',
      artifacts,
    }),
  );
  apps.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  const manifest = {
    feed: FEED_ID,
    generatedAt: new Date().toISOString(),
    apps,
  };
  const manifestBytes = Buffer.from(serializeManifest(manifest), 'utf8');

  const keyText = readKey(args).trim();
  if (!keyText) fail('缺少签名私钥：--key-file / $CEOBUDDY_ANDROID_FEED_SIGN_KEY / --key-hex');
  const privateKey = privateKeyFromSeedHex(keyText);
  const derivedPub = publicKeyHexFromPrivate(privateKey);

  const expectedPub = (args['pub-hex'] || DEFAULT_VERIFY_KEY_HEX).trim();
  if (derivedPub !== expectedPub) {
    fail(
      `私钥推导出的公钥与 --pub-hex/内置验签公钥不一致！\n` +
        `  推导：${derivedPub}\n  期望：${expectedPub}\n` +
        `  说明：私钥与端上硬编码的公钥不是同一对，发布会产出装了也验证不了的包。`,
    );
  }

  writeFileSync(join(siteDir, 'manifest.json'), manifestBytes);
  writeFileSync(join(siteDir, 'manifest.sig'), signManifest(manifestBytes, privateKey));

  console.log(`✓ ${join(siteDir, 'manifest.json')} (${manifestBytes.length} B)`);
  console.log(`✓ ${join(siteDir, 'manifest.sig')}`);
  if (existing) console.log(`· 已保留既有的其它端条目：${apps.filter((a) => a.id !== id).map((a) => a.id).join(', ') || '（无）'}`);
  console.log(`\n下一步（Pages 是整站替换，必须连 H5 素材树一起发）：`);
  console.log(`  wrangler pages deploy ${outDir} --project-name ceobuddy-updates --branch main`);
}

function cmdCheck(args) {
  const outDir = args.out || 'dist/update-site';
  const siteDir = join(outDir, 'android');
  const manifestPath = join(siteDir, 'manifest.json');
  const sigPath = join(siteDir, 'manifest.sig');
  if (!existsSync(manifestPath)) fail(`找不到 ${manifestPath}（先跑一次发布）`);

  const manifestBytes = readFileSync(manifestPath);
  const sig = readFileSync(sigPath, 'utf8');
  const verifyKeyHex = (args['pub-hex'] || DEFAULT_VERIFY_KEY_HEX).trim();

  if (!verifyManifest(manifestBytes, sig, verifyKeyHex)) {
    fail('manifest 签名校验失败（内容被篡改，或 --pub-hex 与签名密钥不匹配）');
  }
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.feed !== FEED_ID) fail(`feed 标识不是 ${FEED_ID}：${manifest.feed}`);
  if (!Array.isArray(manifest.apps) || manifest.apps.length === 0) fail('manifest.apps 为空');

  let problems = 0;
  for (const app of manifest.apps) {
    if (!app.id || !app.version) {
      console.error(`✗ 条目缺 id/version：${JSON.stringify(app)}`);
      problems++;
      continue;
    }
    if (app.artifacts.length === 0) {
      console.error(`✗ ${app.id}@${app.version} 没有 artifact`);
      problems++;
      continue;
    }
    for (const artifact of app.artifacts) {
      const rel = String(artifact.url).replace(/^https?:\/\/[^/]+\//, '');
      const localPath = join(outDir, rel);
      if (!existsSync(localPath)) {
        console.error(`✗ APK 缺失：${localPath}`);
        problems++;
        continue;
      }
      const actual = sha256Hex(readFileSync(localPath));
      if (actual !== artifact.sha256) {
        console.error(`✗ sha256 不符：${rel}\n    清单 ${artifact.sha256}\n    实际 ${actual}`);
        problems++;
        continue;
      }
      if (statSync(localPath).size !== artifact.size) {
        console.error(`✗ 体积不符：${rel}`);
        problems++;
        continue;
      }
      console.log(`✓ ${app.id}@${app.version} ${artifact.abi}  sha256/size 一致`);
    }
  }
  if (problems > 0) fail(`自检未通过（${problems} 处问题）`);
  console.log('✓ manifest 签名有效，所有 APK 校验通过');
}

/** RFC 8032 §7.1 测试向量：证明本机 OpenSSL/运行时的 Ed25519 是对的（CI 前置闸门）。 */
export function selfTest() {
  const vectors = [
    {
      name: 'TEST 1',
      secret: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      msg: '',
      sig: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    },
    {
      name: 'TEST 2',
      secret: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
      public: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
      msg: '72',
      sig: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    },
    // 只保留两条**已用本机 OpenSSL/Bun 实算核对过**的向量。第三条（空消息之外的
    // 多字节样例）曾手抄自 RFC 却无从在此环境核实，宁缺毋滥 —— 需要更多向量时，
    // 先 `--self-test` 实算通过再补进来，别凭记忆填。
  ];
  for (const v of vectors) {
    const priv = privateKeyFromSeedHex(v.secret);
    const derived = publicKeyHexFromPrivate(priv);
    if (derived !== v.public) fail(`${v.name}: 公钥派生不符\n  推导 ${derived}\n  期望 ${v.public}`);
    const msg = Buffer.from(v.msg, 'hex');
    const sig = sign(null, msg, priv).toString('hex');
    if (sig !== v.sig) fail(`${v.name}: 签名不符\n  实际 ${sig}\n  期望 ${v.sig}`);
    if (!verify(null, msg, createPublicKey(priv), Buffer.from(v.sig, 'hex'))) {
      fail(`${v.name}: 验签失败`);
    }
    console.log(`✓ ${v.name} 通过`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args['self-test']) {
    selfTest();
    return;
  }
  if (args.check) {
    cmdCheck(args);
    return;
  }
  cmdPublish(args);
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('publish.mjs') || process.argv[1].endsWith('publish.js'));
if (isDirectRun) main();
