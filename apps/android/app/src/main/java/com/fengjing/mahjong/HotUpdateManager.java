package com.fengjing.mahjong;

import android.content.Context;
import android.content.pm.PackageInfo;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 零依赖 Android 客户端热更新（OTA Web Bundle）管理器：
 * - 支持从 GitHub Releases / 自定义镜像拉取 latest.json（原生通道绕过 WebView CORS）
 * - 支持下载 hot-update-bundle.zip + 实时进度 + SHA-256 完整性校验 + 防 Zip-Slip 解压 + 原子目录切换
 * - 主 WebView 与局域网房主 LanHostServer 共用热更覆写层（hot-www 优先，未命中回退内置 assets/www）
 * - 若用户日后安装了更新的原生 APK（nativeVersion >= hotVersion），自动清理过时热更目录
 */
public final class HotUpdateManager {
    private static final String ASSET_PREFIX = "www/";
    private static final int MAX_REDIRECTS = 6;
    private static final int MAX_TEXT_BYTES = 256 * 1024;
    private static final int MAX_BUNDLE_BYTES = 25 * 1024 * 1024;

    private final Context appContext;
    private final String nativeVersion;
    private final File hotDir;
    private final File stagingDir;
    private final File backupDir;
    private final File tempZipFile;
    private final File metaFile;

    private final AtomicBoolean busy = new AtomicBoolean(false);
    private volatile String activeHotVersion = null;

    // 进度快照（单线程写、UI 轮询读）
    private volatile String state = "idle";
    private volatile int progress = 0;
    private volatile long downloadedBytes = 0L;
    private volatile long totalBytes = 0L;
    private volatile String pendingVersion = "";
    private volatile String lastError = "";

    public HotUpdateManager(Context context) {
        this.appContext = context.getApplicationContext();
        this.nativeVersion = resolveNativeVersion(this.appContext);
        File base = this.appContext.getFilesDir();
        this.hotDir = new File(base, "hot-www");
        this.stagingDir = new File(base, "hot-www-staging");
        this.backupDir = new File(base, "hot-www-backup");
        this.tempZipFile = new File(base, "hot-update.tmp.zip");
        this.metaFile = new File(base, "hot-www-meta.json");
        validateActiveHotBundle();
    }

    private static String resolveNativeVersion(Context ctx) {
        try {
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (info != null && info.versionName != null && !info.versionName.trim().isEmpty()) {
                return info.versionName.trim();
            }
        } catch (Throwable ignored) {
            // fallback below
        }
        return "2.2.0";
    }

    public String getNativeVersion() {
        return nativeVersion;
    }

    public String getEffectiveBundleVersion() {
        String hot = activeHotVersion;
        return (hot != null && !hot.isEmpty()) ? hot : nativeVersion;
    }

    public boolean isHotActive() {
        String hot = activeHotVersion;
        return hot != null && !hot.isEmpty() && new File(hotDir, "index.html").isFile();
    }

    public synchronized void validateActiveHotBundle() {
        activeHotVersion = null;
        if (!metaFile.isFile() || !new File(hotDir, "index.html").isFile()) {
            return;
        }
        try {
            String raw = readTextFile(metaFile);
            JSONObject obj = new JSONObject(raw);
            String ver = obj.optString("version", "").trim();
            String minNative = obj.optString("minNativeVersion", "0.0.0").trim();
            if (!ver.isEmpty()
                && compareSemver(ver, nativeVersion) > 0
                && compareSemver(minNative, nativeVersion) <= 0) {
                activeHotVersion = ver;
                return;
            }
        } catch (Throwable ignored) {
            // corrupted meta -> cleanup
        }
        // 已安装的 APK 版本 >= 热更版本，或不兼容，自动清理过时热更目录
        deleteRecursive(hotDir);
        deleteRecursive(metaFile);
    }

    public InputStream openAssetStream(String relPath) throws IOException {
        if (relPath == null || relPath.isEmpty() || relPath.contains("..") || relPath.contains("\\")) {
            throw new IOException("Invalid asset path");
        }
        String clean = relPath.startsWith("/") ? relPath.substring(1) : relPath;
        if (isHotActive()) {
            try {
                File candidate = new File(hotDir, clean);
                String rootCanon = hotDir.getCanonicalPath();
                String candCanon = candidate.getCanonicalPath();
                if (candCanon.startsWith(rootCanon + File.separator) && candidate.isFile()) {
                    return new FileInputStream(candidate);
                }
            } catch (IOException ignored) {
                // fallback to APK built-in asset
            }
        }
        return appContext.getAssets().open(ASSET_PREFIX + clean);
    }

    public byte[] readAssetBytes(String relPath) {
        try (InputStream is = openAssetStream(relPath)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    public String getVersionInfoJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("platform", "android");
            obj.put("nativeVersion", nativeVersion);
            obj.put("bundleVersion", getEffectiveBundleVersion());
            obj.put("hotActive", isHotActive());
            obj.put("supportsHotUpdate", true);
        } catch (Throwable ignored) {
            // ignore
        }
        return obj.toString();
    }

    public String getProgressJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("state", state);
            obj.put("progress", progress);
            obj.put("downloadedBytes", downloadedBytes);
            obj.put("totalBytes", totalBytes);
            obj.put("version", pendingVersion);
            obj.put("error", lastError);
        } catch (Throwable ignored) {
            // ignore
        }
        return obj.toString();
    }

    public String fetchUrlTextJson(String urlStr) {
        JSONObject res = new JSONObject();
        try {
            if (urlStr == null || (!urlStr.startsWith("https://") && !urlStr.startsWith("http://"))) {
                res.put("ok", false);
                res.put("error", "不支持的更新地址协议");
                return res.toString();
            }
            HttpURLConnection conn = openWithRedirects(urlStr, 8000, 12000);
            try {
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    res.put("ok", false);
                    res.put("status", code);
                    res.put("error", "HTTP " + code);
                    return res.toString();
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 8192)) {
                    byte[] buf = new byte[4096];
                    int n;
                    int total = 0;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_TEXT_BYTES) {
                            throw new IOException("更新清单体积异常");
                        }
                        baos.write(buf, 0, n);
                    }
                }
                res.put("ok", true);
                res.put("status", code);
                res.put("body", baos.toString(StandardCharsets.UTF_8.name()));
            } finally {
                conn.disconnect();
            }
        } catch (Throwable t) {
            try {
                res.put("ok", false);
                res.put("error", t.getMessage() != null ? t.getMessage() : "网络连接失败");
            } catch (Throwable ignored) {
                // ignore
            }
        }
        return res.toString();
    }

    public boolean startHotUpdate(
        String bundleUrl,
        String expectedSha256,
        String targetVersion,
        String minNativeVersion
    ) {
        if (!busy.compareAndSet(false, true)) {
            return false;
        }
        state = "downloading";
        progress = 0;
        downloadedBytes = 0L;
        totalBytes = 0L;
        pendingVersion = targetVersion != null ? targetVersion.trim() : "";
        lastError = "";

        Thread worker = new Thread(() -> {
            try {
                runHotUpdateJob(bundleUrl, expectedSha256, pendingVersion, minNativeVersion);
            } catch (Throwable t) {
                state = "error";
                lastError = t.getMessage() != null ? t.getMessage() : "热更新失败";
                deleteRecursive(tempZipFile);
                deleteRecursive(stagingDir);
            } finally {
                busy.set(false);
            }
        }, "fengjing-hot-update");
        worker.setDaemon(true);
        worker.start();
        return true;
    }

    private void runHotUpdateJob(
        String bundleUrl,
        String expectedSha256,
        String targetVersion,
        String minNativeVersion
    ) throws Exception {
        if (bundleUrl == null || (!bundleUrl.startsWith("https://") && !bundleUrl.startsWith("http://"))) {
            throw new IOException("无效的热更新包地址");
        }
        if (targetVersion == null || targetVersion.isEmpty()) {
            throw new IOException("缺少目标版本号");
        }
        String minNative = (minNativeVersion == null || minNativeVersion.trim().isEmpty())
            ? "0.0.0"
            : minNativeVersion.trim();
        if (compareSemver(minNative, nativeVersion) > 0) {
            throw new IOException("该版本需要安装新版 APK（最低要求 v" + minNative + "）");
        }

        deleteRecursive(tempZipFile);
        deleteRecursive(stagingDir);

        // 1. 下载热更新包并同步计算 SHA-256
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        HttpURLConnection conn = openWithRedirects(bundleUrl, 12000, 30000);
        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("下载热更新包失败（HTTP " + code + "）");
            }
            long contentLen = conn.getContentLengthLong();
            totalBytes = Math.max(0L, contentLen);

            try (InputStream in = new BufferedInputStream(conn.getInputStream(), 16384);
                 FileOutputStream fos = new FileOutputStream(tempZipFile)) {
                byte[] buf = new byte[16384];
                int n;
                long received = 0L;
                while ((n = in.read(buf)) != -1) {
                    received += n;
                    if (received > MAX_BUNDLE_BYTES) {
                        throw new IOException("热更新包超出安全大小限制");
                    }
                    fos.write(buf, 0, n);
                    sha.update(buf, 0, n);
                    downloadedBytes = received;
                    if (totalBytes > 0L) {
                        progress = (int) Math.min(84L, (received * 84L) / totalBytes);
                    } else {
                        progress = Math.min(80, 10 + (int) (received / 32768L));
                    }
                }
            }
        } finally {
            conn.disconnect();
        }

        // 2. 严格校验 SHA-256 完整性
        state = "verifying";
        progress = 88;
        String actualSha = bytesToHex(sha.digest());
        String wantSha = expectedSha256 != null ? expectedSha256.trim().toLowerCase(Locale.ROOT) : "";
        if (!wantSha.isEmpty() && !wantSha.equals(actualSha)) {
            throw new IOException("热更新包校验失败（SHA-256 不匹配），已自动丢弃");
        }

        // 3. 安全解压至 staging 目录（严格防 Zip-Slip）
        state = "extracting";
        progress = 92;
        if (!stagingDir.mkdirs()) {
            throw new IOException("无法创建热更新暂存目录");
        }
        String stagingCanon = stagingDir.getCanonicalPath();
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(tempZipFile), 16384))) {
            ZipEntry entry;
            byte[] buf = new byte[16384];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null || name.isEmpty() || name.startsWith("/") || name.contains("..")) {
                    throw new IOException("检测到非法压缩包路径: " + name);
                }
                File outFile = new File(stagingDir, name);
                String outCanon = outFile.getCanonicalPath();
                if (!outCanon.equals(stagingCanon) && !outCanon.startsWith(stagingCanon + File.separator)) {
                    throw new IOException("检测到路径穿越风险: " + name);
                }
                if (entry.isDirectory()) {
                    if (!outFile.exists() && !outFile.mkdirs()) {
                        throw new IOException("创建目录失败: " + name);
                    }
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists() && !parent.mkdirs()) {
                        throw new IOException("创建父目录失败: " + name);
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = zis.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                    }
                }
                zis.closeEntry();
            }
        }

        if (!new File(stagingDir, "index.html").isFile()) {
            throw new IOException("热更新包缺少 index.html，已中止生效");
        }

        // 4. 原子切换目录并写入 meta
        synchronized (this) {
            deleteRecursive(backupDir);
            if (hotDir.exists() && !hotDir.renameTo(backupDir)) {
                deleteRecursive(hotDir);
            }
            if (!stagingDir.renameTo(hotDir)) {
                if (backupDir.exists()) backupDir.renameTo(hotDir);
                throw new IOException("切换热更新目录失败");
            }
            JSONObject meta = new JSONObject();
            meta.put("version", targetVersion);
            meta.put("minNativeVersion", minNative);
            meta.put("sha256", actualSha);
            meta.put("installedAt", System.currentTimeMillis());
            try (FileOutputStream fos = new FileOutputStream(metaFile)) {
                fos.write(meta.toString().getBytes(StandardCharsets.UTF_8));
            }
            deleteRecursive(backupDir);
            deleteRecursive(tempZipFile);
            activeHotVersion = targetVersion;
        }

        progress = 100;
        state = "ready";
    }

    public synchronized void clearHotUpdate() {
        activeHotVersion = null;
        deleteRecursive(hotDir);
        deleteRecursive(stagingDir);
        deleteRecursive(backupDir);
        deleteRecursive(tempZipFile);
        deleteRecursive(metaFile);
        state = "idle";
        progress = 0;
        downloadedBytes = 0L;
        totalBytes = 0L;
        pendingVersion = "";
        lastError = "";
    }

    private static HttpURLConnection openWithRedirects(
        String urlStr,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws IOException {
        String current = urlStr;
        for (int i = 0; i < MAX_REDIRECTS; i++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestProperty("User-Agent", "FengjingMahjong-Android");
            conn.setRequestProperty("Accept", "*/*");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new IOException("重定向缺少目标地址");
                }
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("重定向次数过多");
    }

    public static int compareSemver(String a, String b) {
        int[] pa = parseSemver(a);
        int[] pb = parseSemver(b);
        for (int i = 0; i < 3; i++) {
            if (pa[i] != pb[i]) return Integer.compare(pa[i], pb[i]);
        }
        return 0;
    }

    private static int[] parseSemver(String raw) {
        int[] out = new int[] { 0, 0, 0 };
        if (raw == null) return out;
        String clean = raw.trim();
        if (clean.startsWith("v") || clean.startsWith("V")) clean = clean.substring(1);
        int dash = clean.indexOf('-');
        if (dash >= 0) clean = clean.substring(0, dash);
        String[] parts = clean.split("\\.");
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            try {
                out[i] = Integer.parseInt(parts[i].replaceAll("[^0-9]", ""));
            } catch (NumberFormatException ignored) {
                out[i] = 0;
            }
        }
        return out;
    }

    private static String readTextFile(File f) throws IOException {
        try (FileInputStream fis = new FileInputStream(f)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return baos.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        // noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
        }
        return sb.toString();
    }
}
