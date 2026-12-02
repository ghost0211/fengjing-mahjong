package com.fengjing.mahjong;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Base64;
import android.view.DisplayCutout;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private static final String VIRTUAL_HOST = "appassets.fengjing.local";
    private static final String START_URL = "http://" + VIRTUAL_HOST + "/index.html";
    private static final String ASSET_PREFIX = "www/";
    private static final int REQ_RECORD_AUDIO = 3091;

    private WebView webView;
    private long lastBackPressMs = 0L;
    private OnBackInvokedCallback backCallback;
    private HotUpdateManager hotUpdateManager;
    private LanDiscoveryManager lanDiscovery;
    private LanHostServer lanHostServer;
    private VoiceMicCapture voiceMicCapture;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        hotUpdateManager = new HotUpdateManager(this);
        lanDiscovery = new LanDiscoveryManager(this);
        lanHostServer = new LanHostServer(this, hotUpdateManager, roomsJson -> lanDiscovery.updateRoomsSnapshot(roomsJson));
        voiceMicCapture = new VoiceMicCapture();

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF091310);
        webView.setOnApplyWindowInsetsListener((view, insets) -> {
            WebView page = (WebView) view;
            WindowInsets rootInsets = page.getRootWindowInsets();
            syncSafeAreaInsets(page, rootInsets != null ? rootInsets : insets);
            return page.onApplyWindowInsets(insets);
        });
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        webView.addJavascriptInterface(
            new AndroidBridge(this, lanHostServer, lanDiscovery, hotUpdateManager),
            "FengjingAndroid"
        );
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new LocalAssetWebViewClient());

        applyImmersiveMode();
        registerBackHandler();

        if (savedInstanceState == null) {
            webView.loadUrl(START_URL);
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    private void registerBackHandler() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = this::handleBackAction;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback
            );
        }
    }

    private void handleBackAction() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastBackPressMs < 2000L) {
            finish();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次返回键退出枫泾麻将", Toast.LENGTH_SHORT).show();
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBackAction();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersiveMode();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveMode();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        if (lanHostServer != null) {
            lanHostServer.stop();
            lanHostServer = null;
        }
        if (lanDiscovery != null) {
            lanDiscovery.dispose();
            lanDiscovery = null;
        }
        if (voiceMicCapture != null) {
            voiceMicCapture.stop();
            voiceMicCapture = null;
        }
        LanForegroundService.stop(this);
        if (webView != null) {
            webView.removeJavascriptInterface("FengjingAndroid");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void applyImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            applyLegacyImmersive();
        }
    }

    @SuppressWarnings("deprecation")
    private void applyLegacyImmersive() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
        );
    }

    @SuppressWarnings("deprecation")
    private void syncSafeAreaInsets(WebView page, WindowInsets insets) {
        String url = page.getUrl();
        if (insets == null || url == null) return;
        Uri uri = Uri.parse(url);
        if (!"http".equals(uri.getScheme()) || !VIRTUAL_HOST.equals(uri.getHost())) return;

        int top = 0;
        int right = 0;
        int bottom = 0;
        int left = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout != null) {
                top = cutout.getSafeInsetTop();
                right = cutout.getSafeInsetRight();
                bottom = cutout.getSafeInsetBottom();
                left = cutout.getSafeInsetLeft();
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            bottom = Math.max(bottom, insets.getInsets(WindowInsets.Type.mandatorySystemGestures()).bottom);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            bottom = Math.max(bottom, insets.getMandatorySystemGestureInsets().bottom);
        }

        float density = page.getResources().getDisplayMetrics().density;
        String script = "(function(){"
            + "var style=document.documentElement.style;"
            + "style.setProperty('--native-safe-top','" + top / density + "px');"
            + "style.setProperty('--native-safe-right','" + right / density + "px');"
            + "style.setProperty('--native-safe-bottom','" + bottom / density + "px');"
            + "style.setProperty('--native-safe-left','" + left / density + "px');"
            + "})()";
        page.evaluateJavascript(script, null);
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        @Override
        public void onPageFinished(WebView view, String url) {
            syncSafeAreaInsets(view, view.getRootWindowInsets());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                return super.shouldInterceptRequest(view, request);
            }

            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) {
                path = "index.html";
            } else if (path.startsWith("/")) {
                path = path.substring(1);
            }

            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-store, no-cache, must-revalidate");

            if (path.contains("..")) {
                return new WebResourceResponse(
                    "text/plain", "UTF-8", 403, "Forbidden", headers, new ByteArrayInputStream(new byte[0])
                );
            }

            try {
                InputStream stream = hotUpdateManager != null
                    ? hotUpdateManager.openAssetStream(path)
                    : getAssets().open(ASSET_PREFIX + path);
                String mime = guessMimeType(path);
                String encoding = isTextMime(mime) ? "UTF-8" : null;
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
            } catch (IOException e) {
                return new WebResourceResponse(
                    "text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0])
                );
            }
        }
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
            || mime.equals("application/javascript")
            || mime.equals("application/json")
            || mime.equals("application/manifest+json")
            || mime.equals("image/svg+xml");
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    void reloadAppForHotUpdate() {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.clearCache(true);
                webView.loadUrl(START_URL + "?hot=" + System.currentTimeMillis());
            }
        });
    }

    boolean copyTextToClipboard(String text) {
        if (text == null) return false;
        final boolean[] ok = new boolean[] { false };
        Runnable task = () -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("fengjing-mahjong", text));
                    ok[0] = true;
                }
            } catch (Throwable ignored) {
                ok[0] = false;
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
            return ok[0];
        }
        CountDownLatch latch = new CountDownLatch(1);
        runOnUiThread(() -> {
            try {
                task.run();
            } finally {
                latch.countDown();
            }
        });
        try {
            latch.await(600, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return ok[0];
    }

    String requestAndStartVoiceMic() {
        if (voiceMicCapture == null) return "语音采集器未初始化";
        if (voiceMicCapture.isRunning()) return "OK";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO));
            return "PENDING_PERMISSION";
        }
        return startVoiceMicInternal();
    }

    private String startVoiceMicInternal() {
        if (voiceMicCapture == null) return "语音采集器未初始化";
        final String[] errHolder = new String[1];
        boolean ok = voiceMicCapture.start(new VoiceMicCapture.FrameListener() {
            @Override
            public void onFrame(String base64Adpcm, float rms) {
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript(
                            "window.__fengjingOnMicFrame && window.__fengjingOnMicFrame('" + base64Adpcm + "'," + rms + ");",
                            null
                        );
                    }
                });
            }

            @Override
            public void onError(String message) {
                errHolder[0] = message;
            }
        });
        return ok ? "OK" : (errHolder[0] != null ? errHolder[0] : "麦克风启动失败");
    }

    void stopVoiceMic() {
        if (voiceMicCapture != null) {
            voiceMicCapture.stop();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RECORD_AUDIO) {
            boolean granted = grantResults != null
                && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            String err = "";
            if (granted) {
                String st = startVoiceMicInternal();
                if (!"OK".equals(st)) {
                    granted = false;
                    err = st;
                }
            } else {
                err = "用户拒绝了麦克风权限";
            }
            final boolean finalGranted = granted;
            final String safeErr = err.replace("\\", "\\\\").replace("'", "\\'");
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.evaluateJavascript(
                        "window.__fengjingOnMicPermission && window.__fengjingOnMicPermission("
                            + (finalGranted ? "true" : "false") + ",'" + safeErr + "');",
                        null
                    );
                }
            });
        }
    }

    private static final class AndroidBridge {
        private final MainActivity activity;
        private final Context context;
        private final LanHostServer hostServer;
        private final LanDiscoveryManager discovery;
        private final HotUpdateManager hotUpdater;

        AndroidBridge(
            MainActivity activity,
            LanHostServer hostServer,
            LanDiscoveryManager discovery,
            HotUpdateManager hotUpdater
        ) {
            this.activity = activity;
            this.context = activity.getApplicationContext();
            this.hostServer = hostServer;
            this.discovery = discovery;
            this.hotUpdater = hotUpdater;
        }

        @JavascriptInterface
        public String getAppVersionInfoJson() {
            return hotUpdater.getVersionInfoJson();
        }

        @JavascriptInterface
        public String fetchUrlText(String url) {
            return hotUpdater.fetchUrlTextJson(url);
        }

        @JavascriptInterface
        public boolean startHotUpdate(String bundleUrl, String sha256, String version, String minNativeVersion) {
            return hotUpdater.startHotUpdate(bundleUrl, sha256, version, minNativeVersion);
        }

        @JavascriptInterface
        public String getHotUpdateProgressJson() {
            return hotUpdater.getProgressJson();
        }

        @JavascriptInterface
        public void applyHotUpdateReload() {
            activity.reloadAppForHotUpdate();
        }

        @JavascriptInterface
        public void clearHotUpdate() {
            hotUpdater.clearHotUpdate();
            activity.reloadAppForHotUpdate();
        }

        @JavascriptInterface
        public boolean copyToClipboard(String text) {
            return activity.copyTextToClipboard(text);
        }

        @JavascriptInterface
        public boolean shareSettlementImage(String base64) {
            if (base64 == null || base64.length() > 1_000_000) return false;
            try {
                byte[] png = Base64.decode(base64, Base64.NO_WRAP);
                if (png.length == 0) return false;
                Uri image = SettlementShareProvider.save(activity, png);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("image/png");
                send.putExtra(Intent.EXTRA_STREAM, image);
                send.setClipData(ClipData.newUri(activity.getContentResolver(), "枫泾麻将结算", image));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.runOnUiThread(() -> activity.startActivity(Intent.createChooser(send, "分享结算")));
                return true;
            } catch (IOException | IllegalArgumentException ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean openExternalUrl(String url) {
            if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
                return false;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean isAndroidApk() {
            return true;
        }

        @JavascriptInterface
        public boolean isLanSupported() {
            return true;
        }

        @JavascriptInterface
        public String getLocalIpsJson() {
            JSONArray arr = new JSONArray();
            for (String ip : discovery.getLocalIpv4Addresses()) arr.put(ip);
            return arr.toString();
        }

        @JavascriptInterface
        public String startLanHost(int preferredPort, String hostName) {
            JSONObject res = new JSONObject();
            try {
                int port = hostServer.start(preferredPort > 0 ? preferredPort : 3002);
                discovery.startBroadcast(port, hostName);
                List<String> ips = discovery.getLocalIpv4Addresses();
                String primaryIp = ips.isEmpty() ? "" : ips.get(0);
                String summary = primaryIp.isEmpty()
                    ? "监听端口 " + port + " · 等待同局域网牌友加入"
                    : "地址 " + primaryIp + ":" + port + " · 保持前台避免休眠";
                LanForegroundService.start(context, summary);

                res.put("ok", true);
                res.put("port", port);
                res.put("hostToken", hostServer.getHostToken());
                res.put("primaryIp", primaryIp);
                JSONArray ipsArr = new JSONArray();
                for (String ip : ips) ipsArr.put(ip);
                res.put("ips", ipsArr);
            } catch (Throwable t) {
                try {
                    res.put("ok", false);
                    res.put("error", t.getMessage() != null ? t.getMessage() : "启动局域网房主失败");
                } catch (Throwable ignored) {
                    // ignore
                }
            }
            return res.toString();
        }

        @JavascriptInterface
        public void stopLanHost() {
            discovery.stopBroadcast();
            hostServer.stop();
            LanForegroundService.stop(context);
        }

        @JavascriptInterface
        public String getLanHostStatusJson() {
            JSONObject res = new JSONObject();
            try {
                List<String> ips = discovery.getLocalIpv4Addresses();
                res.put("running", hostServer.isRunning());
                res.put("port", hostServer.getPort());
                res.put("hostToken", hostServer.getHostToken());
                res.put("primaryIp", ips.isEmpty() ? "" : ips.get(0));
                res.put("guestCount", hostServer.getGuestCount());
                JSONArray ipsArr = new JSONArray();
                for (String ip : ips) ipsArr.put(ip);
                res.put("ips", ipsArr);
            } catch (Throwable ignored) {
                // ignore
            }
            return res.toString();
        }

        @JavascriptInterface
        public boolean startLanDiscovery() {
            return discovery.startDiscovery();
        }

        @JavascriptInterface
        public void stopLanDiscovery() {
            discovery.stopDiscovery();
        }

        @JavascriptInterface
        public String getDiscoveredLanHostsJson() {
            return discovery.getDiscoveredHostsJson();
        }

        @JavascriptInterface
        public String startVoiceMic() {
            return activity.requestAndStartVoiceMic();
        }

        @JavascriptInterface
        public void stopVoiceMic() {
            activity.stopVoiceMic();
        }

        @JavascriptInterface
        public void vibrate(int durationMs) {
            int clamped = Math.max(5, Math.min(80, durationMs));
            try {
                Vibrator vibrator;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    VibratorManager vm =
                        (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                    vibrator = vm != null ? vm.getDefaultVibrator() : null;
                } else {
                    vibrator = getLegacyVibrator();
                }
                if (vibrator != null && vibrator.hasVibrator()) {
                    vibrator.vibrate(
                        VibrationEffect.createOneShot(clamped, VibrationEffect.DEFAULT_AMPLITUDE)
                    );
                }
            } catch (Throwable ignored) {
                // ignore
            }
        }

        @SuppressWarnings("deprecation")
        private Vibrator getLegacyVibrator() {
            return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        }
    }
}
