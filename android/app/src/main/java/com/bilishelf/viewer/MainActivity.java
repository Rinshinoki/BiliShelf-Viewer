package com.bilishelf.viewer;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 101;
    private static final int COVER_PERMISSION_REQUEST = 102;
    private static final int EXPORT_PERMISSION_REQUEST = 103;
    private static final int MAX_COVER_BYTES = 20 * 1024 * 1024;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private final AtomicBoolean coverSaving = new AtomicBoolean(false);
    private String pendingCoverUrl;
    private String pendingCoverBvid;
    private BiliSync biliSync;
    private BiliTagEnrich biliTagEnrich;
    private final AtomicBoolean exportBusy = new AtomicBoolean(false);
    private final AtomicBoolean exportPermissionGranted = new AtomicBoolean(false);
    private volatile CountDownLatch exportPermissionLatch;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        webView.setBackgroundColor(0xFFF6F7FB);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        biliSync = new BiliSync(this);
        biliTagEnrich = new BiliTagEnrich(this, biliSync);
        webView.addJavascriptInterface(new NativeBridge(), "BiliShelfNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    openExternal(uri.toString());
                    return true;
                }
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                return openFileChooser(params);
            }
        });
        webView.loadUrl("file:///android_asset/bilishelf-viewer.html");
        setContentView(webView);
    }

    private boolean openFileChooser(WebChromeClient.FileChooserParams params) {
        try {
            Intent intent = params.createIntent();
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            Intent chooser = Intent.createChooser(intent, "选择 BiliShelf JSON 文件");
            startActivityForResult(chooser, FILE_CHOOSER_REQUEST);
            return true;
        } catch (Exception error) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
                filePathCallback = null;
            }
            Toast.makeText(this, "无法打开系统文件选择器", Toast.LENGTH_LONG).show();
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST || filePathCallback == null) return;
        Uri[] result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        filePathCallback.onReceiveValue(result);
        filePathCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == EXPORT_PERMISSION_REQUEST) {
            exportPermissionGranted.set(grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED);
            CountDownLatch latch = exportPermissionLatch;
            if (latch != null) latch.countDown();
            return;
        }
        if (requestCode != COVER_PERMISSION_REQUEST) return;
        String url = pendingCoverUrl;
        String bvid = pendingCoverBvid;
        pendingCoverUrl = null;
        pendingCoverBvid = null;
        if (url == null || bvid == null) {
            coverSaving.set(false);
            return;
        }
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startCoverDownload(url, bvid);
        } else {
            coverSaving.set(false);
            callbackCoverError(bvid, "未授予存储权限，无法保存封面");
        }
    }

    private void openExternal(String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            startActivity(Intent.createChooser(intent, "选择要打开的浏览器"));
        } catch (Exception error) {
            Toast.makeText(this, "没有可打开该链接的应用", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (biliSync != null) {
            biliSync.shutdown();
        }
        if (biliTagEnrich != null) {
            biliTagEnrich.shutdown();
        }
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("BiliShelfNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private final class NativeBridge {
        @JavascriptInterface
        public boolean copyText(final String text) {
            if (text == null || text.isEmpty()) return false;
            final AtomicBoolean copied = new AtomicBoolean(false);
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(() -> {
                try {
                    ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    manager.setPrimaryClip(ClipData.newPlainText("BiliShelf BV", text));
                    copied.set(true);
                } catch (Exception error) {
                    Toast.makeText(MainActivity.this, "复制失败，请在网页中手动复制", Toast.LENGTH_LONG).show();
                } finally {
                    latch.countDown();
                }
            });
            try {
                latch.await(3, TimeUnit.SECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            return copied.get();
        }

        @JavascriptInterface
        public void openVideo(String bvid, String url) {
            runOnUiThread(() -> {
                String safeUrl = safeVideoUrl(bvid, url);
                SharedPreferences preferences = getPreferences(MODE_PRIVATE);
                String defaultPackage = preferences.getString("default_video_app", "");
                if (!defaultPackage.isEmpty() && launchVideoApp(defaultPackage, bvid, safeUrl)) return;
                if (!defaultPackage.isEmpty()) {
                    preferences.edit().remove("default_video_app").apply();
                }
                showVideoAppChooser(bvid, safeUrl);
            });
        }

        @JavascriptInterface
        public void chooseVideoApp(String bvid, String url) {
            runOnUiThread(() -> showVideoAppChooser(bvid, safeVideoUrl(bvid, url)));
        }

        @JavascriptInterface
        public String listVideoApps(String bvid, String url) {
            try {
                String safeUrl = safeVideoUrl(bvid, url);
                PackageManager packageManager = getPackageManager();
                Map<String, ResolveInfo> infos = new LinkedHashMap<>();
                Map<String, String> labels = new LinkedHashMap<>();
                Intent deepLink = deepLinkIntent(bvid);
                if (deepLink != null) {
                    for (ResolveInfo info : packageManager.queryIntentActivities(deepLink, 0)) {
                        String packageName = info.activityInfo.packageName;
                        CharSequence label = info.loadLabel(packageManager);
                        infos.put(packageName, info);
                        labels.put(packageName, label == null ? packageName : label.toString());
                    }
                }
                for (ResolveInfo info : packageManager.queryIntentActivities(webVideoIntent(safeUrl), 0)) {
                    String packageName = info.activityInfo.packageName;
                    CharSequence label = info.loadLabel(packageManager);
                    infos.put(packageName, info);
                    labels.put(packageName, label == null ? packageName : label.toString());
                }
                List<String> packages = new ArrayList<>(infos.keySet());
                Collections.sort(packages, (left, right) -> labels.get(left)
                        .compareToIgnoreCase(labels.get(right)));
                JSONArray apps = new JSONArray();
                for (String packageName : packages) {
                    JSONObject app = new JSONObject();
                    app.put("package", packageName);
                    app.put("label", labels.get(packageName));
                    app.put("icon", appIconData(infos.get(packageName), packageManager));
                    apps.put(app);
                }
                SharedPreferences preferences = getPreferences(MODE_PRIVATE);
                JSONObject result = new JSONObject();
                result.put("apps", apps);
                result.put("defaultPackage", preferences.getString("default_video_app", ""));
                return result.toString();
            } catch (Exception error) {
                return "{\"apps\":[],\"defaultPackage\":\"\"}";
            }
        }

        @JavascriptInterface
        public boolean openVideoApp(final String packageName, final String bvid, final String url) {
            if (packageName == null || packageName.isEmpty()) return false;
            final AtomicBoolean launched = new AtomicBoolean(false);
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(() -> {
                try {
                    String safeUrl = safeVideoUrl(bvid, url);
                    if (launchVideoApp(packageName, bvid, safeUrl)) {
                        getPreferences(MODE_PRIVATE).edit()
                                .putString("default_video_app", packageName).apply();
                        launched.set(true);
                    }
                } finally {
                    latch.countDown();
                }
            });
            try {
                latch.await(3, TimeUnit.SECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            return launched.get();
        }

        @JavascriptInterface
        public boolean clearDefaultVideoApp() {
            getPreferences(MODE_PRIVATE).edit().remove("default_video_app").apply();
            return true;
        }

        @JavascriptInterface
        public boolean clearCache() {
            final AtomicBoolean cleared = new AtomicBoolean(false);
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(() -> {
                try {
                    if (webView != null) {
                        webView.clearCache(true);
                        cleared.set(true);
                    }
                } catch (Exception ignored) {
                } finally {
                    latch.countDown();
                }
            });
            try {
                latch.await(3, TimeUnit.SECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            return cleared.get();
        }

        @JavascriptInterface
        public void saveCover(final String url, final String bvid) {
            if (!coverSaving.compareAndSet(false, true)) {
                callbackCoverError(bvid, "已有封面正在保存");
                return;
            }
            if (bvid == null || !bvid.matches("BV[0-9A-Za-z]{10}")) {
                coverSaving.set(false);
                callbackCoverError(bvid, "无效的 BV 号");
                return;
            }
            boolean validUrl = false;
            try {
                URI parsed = URI.create(url);
                String host = parsed.getHost();
                validUrl = "https".equalsIgnoreCase(parsed.getScheme()) && host != null
                        && host.toLowerCase(java.util.Locale.ROOT).matches("(.*\\.)?hdslb\\.com");
            } catch (Exception ignored) {
            }
            if (!validUrl) {
                coverSaving.set(false);
                callbackCoverError(bvid, "封面链接不合法");
                return;
            }
            if (Build.VERSION.SDK_INT < 29
                    && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                // 授权结果回来前保持占用标记，避免并发保存
                runOnUiThread(() -> {
                    pendingCoverUrl = url;
                    pendingCoverBvid = bvid;
                    requestPermissions(
                            new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                            COVER_PERMISSION_REQUEST);
                });
                return;
            }
            startCoverDownload(url, bvid);
        }

        // ------------------------------------------------------------------
        // v1.3.0 新增：B站扫码登录＋收藏夹同步＋导出（旧方法全部保留）
        // ------------------------------------------------------------------

        @JavascriptInterface
        public String biliLoginStatus() {
            return biliSync.loginStatus();
        }

        @JavascriptInterface
        public void biliQrLoginStart() {
            biliSync.qrLoginStart();
        }

        @JavascriptInterface
        public void biliQrLoginCancel() {
            biliSync.qrLoginCancel();
        }

        @JavascriptInterface
        public boolean biliLogout() {
            return biliSync.logout();
        }

        @JavascriptInterface
        public void syncFavorites() {
            biliSync.syncFavorites();
        }

        @JavascriptInterface
        public void biliListFolders() {
            biliSync.listFolders();
        }

        /** v1.5.0：传入 {"mediaIds":[…]} 仅同步所选收藏夹；旧无参方法仍为全量。 */
        @JavascriptInterface
        public void syncFavorites(String scopeJson) {
            biliSync.syncFavorites(scopeJson);
        }

        /** 唯一命名入口：网页选择范围后优先调用，避免 WebView 对同名重载的解析差异。 */
        @JavascriptInterface
        public void syncFavoritesScoped(String scopeJson) {
            biliSync.syncFavorites(scopeJson);
        }

        @JavascriptInterface
        public void syncCancel() {
            biliSync.syncCancel();
        }

        // v1.4.0 新增：同步韧性（暂停/续跑/停止/状态/页落库确认）
        @JavascriptInterface
        public void syncPause() {
            biliSync.syncPause();
        }

        @JavascriptInterface
        public void syncResume() {
            biliSync.syncResume();
        }

        @JavascriptInterface
        public void syncStop() {
            biliSync.syncStop();
        }

        @JavascriptInterface
        public String syncStatus() {
            return biliSync.syncStatus();
        }

        @JavascriptInterface
        public void syncPageAck(String json) {
            biliSync.syncPageAck(json);
        }

        @JavascriptInterface
        public void syncPageFail(String json) {
            biliSync.syncPageFail(json);
        }

        // ------------------------------------------------------------------
        // v1.3.0 新增：官方标签批量富化（原生周期跑批，只读）
        // ------------------------------------------------------------------

        @JavascriptInterface
        public void tagsEnrichStart(String candidatesJson, int batchSize, int intervalSeconds) {
            biliTagEnrich.start(candidatesJson, batchSize, intervalSeconds);
        }

        @JavascriptInterface
        public void tagsEnrichPause() {
            biliTagEnrich.pause();
        }

        @JavascriptInterface
        public void tagsEnrichResume() {
            biliTagEnrich.resume();
        }

        @JavascriptInterface
        public void tagsEnrichStop() {
            biliTagEnrich.stop();
        }

        @JavascriptInterface
        public String tagsEnrichStatus() {
            return biliTagEnrich.status();
        }

        @JavascriptInterface
        public boolean exportJson(final String filename, final String content) {
            if (content == null) return false;
            if (!exportBusy.compareAndSet(false, true)) return false;
            try {
                String safeName = sanitizeExportName(filename);
                if (Build.VERSION.SDK_INT < 29
                        && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
                    // 与保存封面相同的运行时授权流程；桥线程等待授权结果（UI 线程不阻塞）
                    exportPermissionGranted.set(false);
                    exportPermissionLatch = new CountDownLatch(1);
                    runOnUiThread(() -> requestPermissions(
                            new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                            EXPORT_PERMISSION_REQUEST));
                    try {
                        exportPermissionLatch.await(60, TimeUnit.SECONDS);
                    } catch (InterruptedException error) {
                        Thread.currentThread().interrupt();
                        return false;
                    } finally {
                        exportPermissionLatch = null;
                    }
                    if (!exportPermissionGranted.get()) return false;
                }
                writeExportJson(safeName, content);
                return true;
            } catch (Exception error) {
                return false;
            } finally {
                exportBusy.set(false);
            }
        }
    }

    /** 供 BiliSync 在 UI 线程执行网页回调；webView 已销毁时静默丢弃。 */
    void evalJs(final String script) {
        runOnUiThread(() -> {
            if (webView == null) return;
            webView.evaluateJavascript(script, null);
        });
    }

    private String sanitizeExportName(String filename) {
        String name = filename == null ? "" : filename.trim();
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (name.isEmpty()) name = "bilishelf-export.json";
        if (!name.toLowerCase(java.util.Locale.ROOT).endsWith(".json")) name = name + ".json";
        if (name.length() > 128) name = name.substring(name.length() - 128);
        return name;
    }

    private void writeExportJson(String fileName, String content) throws IOException {
        byte[] data = content.getBytes(StandardCharsets.UTF_8);
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
            values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
            values.put(MediaStore.Downloads.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/BiliShelf");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri item = getContentResolver()
                    .insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException("无法创建下载条目");
            try {
                OutputStream output = getContentResolver().openOutputStream(item);
                if (output == null) throw new IOException("无法写入下载条目");
                output.write(data);
                output.close();
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(item, values, null, null);
            } catch (IOException error) {
                getContentResolver().delete(item, null, null);
                throw error;
            }
            return;
        }
        File directory = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "BiliShelf");
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IOException("无法创建下载目录");
        }
        File file = new File(directory, fileName);
        FileOutputStream output = new FileOutputStream(file);
        output.write(data);
        output.close();
        MediaScannerConnection.scanFile(this,
                new String[]{file.getAbsolutePath()}, new String[]{"application/json"}, null);
    }

    private Intent deepLinkIntent(String bvid) {
        if (bvid == null || !bvid.matches("BV[0-9A-Za-z]{10}")) return null;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("bilibili://video/" + bvid));
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        return intent;
    }

    private Intent webVideoIntent(String safeUrl) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl));
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        return intent;
    }

    private boolean packageHandles(Intent intent, String packageName) {
        if (intent == null || packageName == null) return false;
        PackageManager packageManager = getPackageManager();
        for (ResolveInfo info : packageManager.queryIntentActivities(intent, 0)) {
            if (packageName.equals(info.activityInfo.packageName)) return true;
        }
        return false;
    }

    private Intent launchIntentForPackage(String packageName, String bvid, String safeUrl) {
        Intent deepLink = deepLinkIntent(bvid);
        if (packageHandles(deepLink, packageName)) {
            deepLink.setPackage(packageName);
            return deepLink;
        }
        Intent web = webVideoIntent(safeUrl);
        if (packageHandles(web, packageName)) {
            web.setPackage(packageName);
            return web;
        }
        return null;
    }

    private boolean launchVideoApp(String packageName, String bvid, String safeUrl) {
        try {
            Intent intent = launchIntentForPackage(packageName, bvid, safeUrl);
            if (intent == null) throw new IllegalStateException("应用已不支持该链接");
            startActivity(intent);
            return true;
        } catch (Exception error) {
            SharedPreferences preferences = getPreferences(MODE_PRIVATE);
            if (packageName.equals(preferences.getString("default_video_app", ""))) {
                preferences.edit().remove("default_video_app").apply();
            }
            Toast.makeText(this, "默认应用无法打开，请重新选择", Toast.LENGTH_LONG).show();
            return false;
        }
    }

    private void showVideoAppChooser(String bvid, String safeUrl) {
        Map<String, String> apps = new LinkedHashMap<>();
        PackageManager packageManager = getPackageManager();
        Intent deepLink = deepLinkIntent(bvid);
        if (deepLink != null) {
            for (ResolveInfo info : packageManager.queryIntentActivities(deepLink, 0)) {
                String packageName = info.activityInfo.packageName;
                CharSequence label = info.loadLabel(packageManager);
                apps.put(packageName, label == null ? packageName : label.toString());
            }
        }
        for (ResolveInfo info : packageManager.queryIntentActivities(webVideoIntent(safeUrl), 0)) {
            String packageName = info.activityInfo.packageName;
            CharSequence label = info.loadLabel(packageManager);
            apps.put(packageName, label == null ? packageName : label.toString());
        }
        if (apps.isEmpty()) {
            launchSystemVideoChooser(bvid, safeUrl);
            return;
        }

        List<String> packages = new ArrayList<>(apps.keySet());
        Collections.sort(packages, (left, right) -> apps.get(left)
                .compareToIgnoreCase(apps.get(right)));
        SharedPreferences preferences = getPreferences(MODE_PRIVATE);
        String defaultPackage = preferences.getString("default_video_app", "");
        String[] labels = new String[packages.size()];
        for (int index = 0; index < packages.size(); index++) {
            String packageName = packages.get(index);
            labels[index] = apps.get(packageName)
                    + (packageName.equals(defaultPackage) ? " · 当前默认" : "");
        }

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("选择打开应用（选择后设为默认）")
                .setItems(labels, (dialog, which) -> {
                    String packageName = packages.get(which);
                    if (launchVideoApp(packageName, bvid, safeUrl)) {
                        preferences.edit().putString("default_video_app", packageName).apply();
                    }
                })
                .setNegativeButton("取消", null);
        if (!defaultPackage.isEmpty()) {
            builder.setNeutralButton("清除默认", (dialog, which) -> {
                preferences.edit().remove("default_video_app").apply();
                Toast.makeText(this, "已清除默认打开应用", Toast.LENGTH_SHORT).show();
            });
        }
        builder.show();
    }

    private void launchSystemVideoChooser(String bvid, String safeUrl) {
        try {
            Intent chooser = Intent.createChooser(webVideoIntent(safeUrl), "选择要打开 B 站视频的应用");
            Intent deepLink = deepLinkIntent(bvid);
            if (deepLink != null) {
                chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{deepLink});
            }
            startActivity(chooser);
        } catch (Exception error) {
            Toast.makeText(this, "没有可打开该视频的应用", Toast.LENGTH_LONG).show();
        }
    }

    private String safeVideoUrl(String bvid, String url) {
        String fallback = "https://www.bilibili.com/video/"
                + Uri.encode(bvid == null ? "" : bvid) + "/";
        if (bvid == null || !bvid.matches("BV[0-9A-Za-z]{10}")) return fallback;
        try {
            URI parsed = URI.create(url);
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if ("https".equalsIgnoreCase(scheme) && host != null
                    && host.toLowerCase(java.util.Locale.ROOT).matches("(.*\\.)?bilibili\\.com")) {
                return parsed.toString();
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    private String appIconData(ResolveInfo info, PackageManager packageManager) {
        try {
            Drawable drawable = info.loadIcon(packageManager);
            if (drawable == null) return "";
            int width = drawable.getIntrinsicWidth();
            int height = drawable.getIntrinsicHeight();
            if (width <= 0 || height <= 0) {
                width = 96;
                height = 96;
            }
            double scale = Math.min(1.0, 96.0 / Math.max(width, height));
            int targetWidth = Math.max(1, (int) Math.round(width * scale));
            int targetHeight = Math.max(1, (int) Math.round(height * scale));
            Bitmap bitmap = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, targetWidth, targetHeight);
            drawable.draw(canvas);
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, buffer);
            bitmap.recycle();
            return "data:image/png;base64,"
                    + Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP);
        } catch (Exception error) {
            return "";
        }
    }

    private void startCoverDownload(final String url, final String bvid) {
        new Thread(() -> {
            try {
                String[] mimeHolder = new String[1];
                byte[] data = downloadCover(url, mimeHolder);
                String mime = resolveCoverMime(mimeHolder[0], url);
                String extension = coverExtension(mime);
                saveCoverToGallery(data, bvid, mime, extension);
                callbackCoverSaved(bvid, "相册 Pictures/BiliShelf");
            } catch (Exception error) {
                String message = error.getMessage();
                callbackCoverError(bvid,
                        message == null || message.isEmpty() ? "封面保存失败" : message);
            } finally {
                coverSaving.set(false);
            }
        }).start();
    }

    private byte[] downloadCover(String url, String[] mimeHolder) throws IOException {
        URL current = new URL(url);
        // 手动跟随重定向，确保每一跳都是 https 且属于 hdslb.com
        for (int hop = 0; hop < 5; hop++) {
            String host = current.getHost().toLowerCase(java.util.Locale.ROOT);
            if (!"https".equalsIgnoreCase(current.getProtocol())
                    || !host.matches("(^|\\.)hdslb\\.com$")) {
                throw new IOException("封面链接必须是 https 且属于 hdslb.com");
            }
            HttpURLConnection connection = (HttpURLConnection) current.openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setInstanceFollowRedirects(false);
            try {
                int code = connection.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == 303 || code == 307 || code == 308) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new IOException("重定向缺少目标地址");
                    current = new URL(current, location);
                    continue;
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new IOException("封面下载失败（HTTP " + code + "）");
                }
                String mime = connection.getContentType();
                if (mime != null) {
                    int semicolon = mime.indexOf(';');
                    if (semicolon >= 0) mime = mime.substring(0, semicolon);
                    mimeHolder[0] = mime.trim();
                }
                InputStream input = connection.getInputStream();
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int total = 0;
                int read;
                while ((read = input.read(chunk)) != -1) {
                    total += read;
                    if (total > MAX_COVER_BYTES) throw new IOException("封面超过 20 MiB 限制");
                    buffer.write(chunk, 0, read);
                }
                input.close();
                return buffer.toByteArray();
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("封面重定向次数过多");
    }

    private String resolveCoverMime(String contentType, String url) {
        if (contentType != null && !contentType.isEmpty()) {
            return contentType.toLowerCase(java.util.Locale.ROOT);
        }
        String path = url;
        int cut = path.indexOf('?');
        if (cut >= 0) path = path.substring(0, cut);
        cut = path.indexOf('#');
        if (cut >= 0) path = path.substring(0, cut);
        path = path.toLowerCase(java.util.Locale.ROOT);
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".webp")) return "image/webp";
        if (path.endsWith(".gif")) return "image/gif";
        return "image/jpeg";
    }

    private String coverExtension(String mime) {
        if ("image/png".equals(mime)) return "png";
        if ("image/webp".equals(mime)) return "webp";
        if ("image/gif".equals(mime)) return "gif";
        return "jpg";
    }

    private void saveCoverToGallery(byte[] data, String bvid, String mime, String extension)
            throws IOException {
        String fileName = bvid + "." + extension;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime);
            values.put(MediaStore.Images.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_PICTURES + "/BiliShelf");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri item = getContentResolver()
                    .insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException("无法创建相册条目");
            try {
                OutputStream output = getContentResolver().openOutputStream(item);
                if (output == null) throw new IOException("无法写入相册条目");
                output.write(data);
                output.close();
                values.clear();
                values.put(MediaStore.Images.Media.IS_PENDING, 0);
                getContentResolver().update(item, values, null, null);
            } catch (IOException error) {
                getContentResolver().delete(item, null, null);
                throw error;
            }
            return;
        }
        File directory = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                "BiliShelf");
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IOException("无法创建相册目录");
        }
        File file = new File(directory, fileName);
        FileOutputStream output = new FileOutputStream(file);
        output.write(data);
        output.close();
        MediaScannerConnection.scanFile(this,
                new String[]{file.getAbsolutePath()}, new String[]{mime}, null);
    }

    private void callbackCoverSaved(final String bvid, final String location) {
        runOnUiThread(() -> {
            if (webView == null) return;
            webView.evaluateJavascript(
                    "window.bilishelfNativeCoverSaved && window.bilishelfNativeCoverSaved("
                            + JSONObject.quote(bvid) + "," + JSONObject.quote(location) + ")",
                    null);
        });
    }

    private void callbackCoverError(final String bvid, final String message) {
        runOnUiThread(() -> {
            if (webView == null) return;
            webView.evaluateJavascript(
                    "window.bilishelfNativeCoverError && window.bilishelfNativeCoverError("
                            + JSONObject.quote(bvid) + "," + JSONObject.quote(message) + ")",
                    null);
        });
    }
}
