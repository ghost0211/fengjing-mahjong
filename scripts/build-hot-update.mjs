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
  `枫泾麻将 ${tag} 重大更新（含安卓语音聊天原生权限，建议更新安装新版）：\n• 新增互联网纯客户端 P2P 跨网组网（免云服务器，支持 6 位房号自动直连 + 微信离线口令兜底）；\n• 新增真人联机实时语音聊天（自由麦 / 按住说话 / 单独静音任意他人）；\n• 新增联机可调决策倒计时（出牌 10/15/20 秒、事件 5/7/10 秒，超时随机出牌）；\n• 真人局全面取消 AI 托管，新增随时暂停与任意人继续；\n• 新增地道沪语（上海话）全套语音包 + 120 条单番/组合番胡牌配音，修正大吊车 ×2（叠碰碰胡 ×4 合 ×8）与「全风向」命名；\n• 修复开局抓牌按已排序显示导致前 4 张易全万子的视觉偏差，掷骰后抓牌同时原地翻开百搭。`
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
