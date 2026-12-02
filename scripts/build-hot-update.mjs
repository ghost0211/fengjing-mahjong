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
  `枫泾麻将 ${tag} 新特性与规则修复：\n• 修复开局掷骰起摸位置：严格按规则跳过较小点数牌堆、从下一堆起摸，同步修正 3D 抓牌飞牌起点与百搭移尾时机；\n• 3D / 2.5D 杠牌全面升级为拟真叠放样式（第 4 张牌叠放于中间牌上方，节省副露横向空间，暗杠视角同步清晰区分）；\n• 新增房主局数限制（10 局 / 20 局 / 40 局 / 无限）与本场结束结算战绩图分享（安卓/iOS 原生系统分享面板、桌面端一键导出 PNG）；\n• 内置第 8 套语音包「沪语男声」（全套 65 句上海话男声配音）。`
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
