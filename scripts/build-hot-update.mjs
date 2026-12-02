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
  `枫泾麻将 ${tag} 热更新升级：\n• 新增房主可调番数封顶（16 倍 / 32 倍 / 不限）：全风向可叠加碰碰胡/无百搭/杠开，天胡地胡基础倍率升级为 ×64，机器人决策与听牌提示同步适配房间封顶；\n• 优化四方牌河长局排版（3D / 2.5D 超过 18 张自动向行尾扩展列数并等比缩放，杜绝转角重叠），修复切换桌布皮肤覆盖非象牙牌面材质的样式冲突；\n• 优化含百搭向听数单门组合缓存，显著加快机器人与听牌提示计算速度。`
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
