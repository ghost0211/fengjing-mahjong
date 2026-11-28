#!/usr/bin/env node
/**
 * 构建枫泾麻将客户端热更新产物：
 * 1. 将 apps/client/dist/ 打包为 hot-update-bundle.zip
 * 2. 计算精确 SHA-256 与文件体积
 * 3. 生成 latest.json 清单（同时包含热更新包与 Android / Windows 安装包直链）
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const clientDistDir = join(repoRoot, 'apps/client/dist');
const outDir = resolve(repoRoot, process.env.OTA_OUT_DIR || 'dist-ota');

if (!existsSync(join(clientDistDir, 'index.html'))) {
  throw new Error('请先运行 npm run build 生成 apps/client/dist 后再构建热更新包');
}

const tauriConf = JSON.parse(
  readFileSync(join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
);

const rawVersion = (process.env.RELEASE_VERSION || process.env.GITHUB_REF_NAME || tauriConf.version || '2.3.0')
  .trim()
  .replace(/^[vV]/, '');
const tag = `v${rawVersion}`;
const minNativeVersion = (process.env.MIN_NATIVE_VERSION || '2.3.0').trim().replace(/^[vV]/, '');
const repo = process.env.GITHUB_REPOSITORY || 'ghost0211/fengjing-mahjong';
const notes = (
  process.env.RELEASE_NOTES ||
  `枫泾麻将 ${tag} 热更新修复：\n• 修复微信离线口令直连（零云兜底）生成/解析口令时因 CompressionStream 背压死锁导致一直卡住的问题；\n• 修复安卓 WebView 点击复制口令/房号无法写入系统剪贴板的问题。`
).trim();

mkdirSync(outDir, { recursive: true });
const bundleZipPath = join(outDir, 'hot-update-bundle.zip');
rmSync(bundleZipPath, { force: true });

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${clientDistDir}\\*' -DestinationPath '${bundleZipPath}' -Force`,
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync('zip', ['-rq', '-9', bundleZipPath, '.'], {
    cwd: clientDistDir,
    stdio: 'inherit',
  });
}

const zipBuf = readFileSync(bundleZipPath);
const sha256 = createHash('sha256').update(zipBuf).digest('hex');
const size = statSync(bundleZipPath).size;

const dlBase = `https://github.com/${repo}/releases/download/${tag}`;
const manifest = {
  version: rawVersion,
  minNativeVersion,
  publishedAt: new Date().toISOString(),
  notes,
  bundleUrl: `${dlBase}/hot-update-bundle.zip`,
  bundleSha256: sha256,
  bundleSize: size,
  androidApkUrl: `${dlBase}/fengjing-mahjong-android.apk`,
  windowsSetupUrl: `${dlBase}/fengjing-mahjong-windows-x64-setup.exe`,
  windowsPortableUrl: `${dlBase}/fengjing-mahjong-windows-x64-portable.zip`,
  releasePageUrl: `https://github.com/${repo}/releases/tag/${tag}`,
};

const manifestPath = join(outDir, 'latest.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`✅ 热更新包构建成功: ${bundleZipPath} (${(size / 1024).toFixed(1)} KB)`);
console.log(`   SHA-256: ${sha256}`);
console.log(`✅ 更新清单已生成: ${manifestPath} (v${rawVersion}, minNative=v${minNativeVersion})`);
