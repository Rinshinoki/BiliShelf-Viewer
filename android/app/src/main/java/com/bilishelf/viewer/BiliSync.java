package com.bilishelf.viewer;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.util.Base64;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v1.3.0 B站扫码登录＋收藏夹只读同步。
 * 参照 BiliShelf 插件 extension/entrypoints/background.ts 的接口、字段映射与节流策略。
 * Portions derived from BiliShelf (https://github.com/TLRKFXE/BiliShelf), MIT, Copyright (c) 2026 TLRK — full text in LICENSES/BiliShelf-MIT.txt.
 * 凭证仅保存在 Activity 私有 SharedPreferences，绝不上传。
 * 所有网页回调经 MainActivity.evalJs 在 UI 线程 evaluateJavascript，参数用 JSONObject.quote 转义。
 * bilishelfSyncProgress / bilishelfSyncDone 收到的是 JSON 字符串（网页侧 JSON.parse）。
 */
final class BiliSync {
    private static final String BILI_ORIGIN = "https://www.bilibili.com";
    private static final String NAV_API = "https://api.bilibili.com/x/web-interface/nav";
    private static final String FOLDERS_API = "https://api.bilibili.com/x/v3/fav/folder/created/list-all";
    private static final String RESOURCE_API = "https://api.bilibili.com/x/v3/fav/resource/list";
    private static final String VIEW_API = "https://api.bilibili.com/x/web-interface/view";
    private static final String QR_GENERATE_API =
            "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
    private static final String QR_POLL_API =
            "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
    private static final String USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    private static final String DEFAULT_COVER = "https://i0.hdslb.com/bfs/archive/placeholder.jpg";

    private static final int TIMEOUT_MS = 18_000;
    // v1.4.0 节流留余量（插件原版页间约 420–1350ms 自适应，这里固定放慢降风控）
    private static final int META_GAP_MS = 450;
    private static final int META_GAP_JITTER_MS = 250;
    private static final int PAGE_GAP_MS = 1200;
    private static final int PAGE_GAP_JITTER_MS = 600;
    private static final int FOLDER_GAP_MS = 2000;
    private static final int FOLDER_GAP_JITTER_MS = 1000;
    private static final int COOLDOWN_EVERY_VIDEOS = 200;
    private static final int COOLDOWN_MS = 12_000;
    private static final int COOLDOWN_JITTER_MS = 4_000;
    private static final long TRANSIENT_BASE_MS = 2_000L;
    private static final long TRANSIENT_CAP_MS = 300_000L;
    private static final long ACK_TIMEOUT_MS = 60_000L;
    private static final int PAGE_SIZE = 20;
    private static final int QR_SIZE_PX = 512;
    private static final long QR_POLL_INTERVAL_MS = 2_000;
    private static final long QR_TOTAL_CAP_MS = 180_000;
    private static final int MAX_BODY_BYTES = 16 * 1024 * 1024;
    // 与插件 REMOTE_FAVORITE_ORDER_FALLBACK_BASE_MS 一致：fav_time 缺失时按远端顺序兜底
    private static final long FAV_ORDER_FALLBACK_BASE_MS = 1_000_000_000_000L;

    static final String PREF_SESSDATA = "bili_sessdata";
    private static final String PREF_JCT = "bili_jct";
    private static final String PREF_MID = "bili_mid";
    private static final String PREF_UNAME = "bili_uname";
    private static final String PREF_CKMD5 = "bili_dedeuserid_ckmd5";
    static final String PREF_SYNC_CHECKPOINT = "bili_sync_checkpoint";

    private final MainActivity activity;
    private final Random random = new Random();
    private final AtomicBoolean qrRunning = new AtomicBoolean(false);
    private final AtomicBoolean foldersRunning = new AtomicBoolean(false);
    private volatile boolean qrCancelled = false;
    private final AtomicBoolean syncRunning = new AtomicBoolean(false);
    private volatile boolean syncCancelled = false;
    private volatile boolean syncStopRequested = false;
    private volatile boolean syncManualPause = false;
    private final Object syncLock = new Object();
    // 以下同步状态由 syncLock 保护（单工作线程写，ack/控制桥线程读写）
    private String syncPhase = "idle";
    private long syncNextRunAt = 0L;
    private int syncRiskCount = 0;
    private int syncRetryAttempt = 0;
    private String syncLastError = null;
    private String syncSessionId = null;
    private String syncFolderTitle = "";
    private int syncFolderIndex = 0;
    private int syncFolderTotal = 0;
    private int syncVideosProcessed = 0;
    private JSONArray cpOrder = new JSONArray();
    private JSONArray cpTitles = new JSONArray();
    private int cpFolderIndex = 0;
    private int cpPage = 1;
    private final java.util.LinkedHashSet<String> cpSeen = new java.util.LinkedHashSet<>();
    private final java.util.HashSet<Long> cpCompleted = new java.util.HashSet<>();
    private JSONObject cpSummary = new JSONObject();
    private java.util.List<String> pendingSeen = new ArrayList<>();
    private boolean pendingFolderComplete = false;
    private int ackFolderIndex = -1;
    private int ackPage = -1;
    private boolean acked = false;

    BiliSync(MainActivity activity) {
        this.activity = activity;
    }

    SharedPreferences prefs() {
        return activity.getPreferences(Activity.MODE_PRIVATE);
    }

    private void eval(String script) {
        activity.evalJs(script);
    }

    /** 停止所有后台循环（Activity 销毁时调用）；同步断点保留以便续跑。 */
    void shutdown() {
        qrCancelled = true;
        syncStopRequested = true;
        synchronized (syncLock) {
            syncLock.notifyAll();
        }
    }

    // ------------------------------------------------------------------
    // 登录态
    // ------------------------------------------------------------------

    String loginStatus() {
        try {
            SharedPreferences preferences = prefs();
            String sessdata = preferences.getString(PREF_SESSDATA, "");
            JSONObject result = new JSONObject();
            result.put("loggedIn", sessdata != null && !sessdata.isEmpty());
            result.put("mid", preferences.getLong(PREF_MID, 0L));
            result.put("uname", preferences.getString(PREF_UNAME, ""));
            return result.toString();
        } catch (Exception error) {
            return "{\"loggedIn\":false,\"mid\":0,\"uname\":\"\"}";
        }
    }

    boolean logout() {
        try {
            prefs().edit()
                    .remove(PREF_SESSDATA)
                    .remove(PREF_JCT)
                    .remove(PREF_MID)
                    .remove(PREF_UNAME)
                    .remove(PREF_CKMD5)
                    .apply();
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    /** v1.5.0：异步列出可同步的远端收藏夹（名称、视频数、remoteMediaId），只读。 */
    void listFolders() {
        if (!foldersRunning.compareAndSet(false, true)) return;
        new Thread(() -> {
            String error = null;
            JSONArray folders = new JSONArray();
            try {
                String sessdata = prefs().getString(PREF_SESSDATA, "");
                if (sessdata == null || sessdata.isEmpty()) throw new IOException("请先登录 B 站");
                String cookie = buildCookieHeader();
                long[] throttle = {0L};
                JSONObject nav = fetchBiliJson(NAV_API, cookie, false, throttle);
                long mid = nav == null ? 0L : nav.optLong("mid", 0L);
                if (nav == null || !nav.optBoolean("isLogin", false) || mid <= 0) {
                    throw new IOException("登录已失效，请重新扫码登录");
                }
                JSONObject folderData = fetchBiliJson(FOLDERS_API + "?up_mid=" + mid, cookie, false, throttle);
                JSONArray list = folderData == null ? null : folderData.optJSONArray("list");
                if (list == null) throw new IOException("获取收藏夹列表失败，请稍后重试");
                for (int i = 0; i < list.length(); i++) {
                    JSONObject item = list.optJSONObject(i);
                    if (item == null) continue;
                    long remoteId = item.optLong("id", 0L);
                    if (remoteId <= 0) remoteId = item.optLong("media_id", 0L);
                    String title = item.optString("title", "").trim();
                    if (remoteId <= 0 || title.isEmpty()) continue;
                    long mediaCount = item.optLong("media_count", item.optLong("mediaCount", 0L));
                    if (mediaCount < 0) mediaCount = 0;
                    JSONObject folder = new JSONObject();
                    folder.put("remoteMediaId", remoteId);
                    folder.put("title", title);
                    folder.put("mediaCount", mediaCount);
                    folders.put(folder);
                }
            } catch (Exception caught) {
                error = messageOf(caught);
            } finally {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("ok", error == null);
                    if (error == null) payload.put("folders", folders);
                    else payload.put("error", error.trim().isEmpty() ? "获取收藏夹列表失败" : error);
                    eval("window.bilishelfFoldersList && window.bilishelfFoldersList("
                            + JSONObject.quote(payload.toString()) + ")");
                } catch (Exception ignored) {
                }
                foldersRunning.set(false);
            }
        }, "bili-folder-list").start();
    }

    String buildCookieHeader() {
        SharedPreferences preferences = prefs();
        StringBuilder cookie = new StringBuilder("SESSDATA=")
                .append(preferences.getString(PREF_SESSDATA, ""));
        String jct = preferences.getString(PREF_JCT, "");
        if (jct != null && !jct.isEmpty()) cookie.append("; bili_jct=").append(jct);
        long mid = preferences.getLong(PREF_MID, 0L);
        if (mid > 0) cookie.append("; DedeUserID=").append(mid);
        String ckMd5 = preferences.getString(PREF_CKMD5, "");
        if (ckMd5 != null && !ckMd5.isEmpty()) cookie.append("; DedeUserID_ckMd5=").append(ckMd5);
        return cookie.toString();
    }

    // ------------------------------------------------------------------
    // 扫码登录
    // ------------------------------------------------------------------

    void qrLoginStart() {
        // 重入保护：已有登录流程在跑时直接忽略，避免双重轮询
        if (!qrRunning.compareAndSet(false, true)) return;
        qrCancelled = false;
        new Thread(() -> {
            try {
                runQrLogin();
            } catch (Exception error) {
                if (!qrCancelled) qrStatus("error", messageOf(error));
            } finally {
                qrRunning.set(false);
            }
        }, "bili-qr-login").start();
    }

    void qrLoginCancel() {
        qrCancelled = true;
    }

    private void runQrLogin() throws Exception {
        HttpResult generated = httpGet(QR_GENERATE_API, null);
        if (generated.status == 412) throw new IOException("B站风控拦截（412），请稍后再试");
        JSONObject payload = parseJsonBody(generated);
        if (generated.status != 200 || payload.optInt("code", -1) != 0) {
            throw new IOException("获取登录二维码失败（HTTP " + generated.status + "）");
        }
        JSONObject data = payload.optJSONObject("data");
        String qrUrl = data == null ? "" : data.optString("url", "").trim();
        String qrcodeKey = data == null ? "" : data.optString("qrcode_key", "").trim();
        if (qrUrl.isEmpty() || qrcodeKey.isEmpty()) {
            throw new IOException("二维码接口返回无效数据");
        }
        String dataUrl = qrPngDataUrl(qrUrl);
        eval("window.bilishelfQrReady && window.bilishelfQrReady("
                + JSONObject.quote(dataUrl) + ")");
        qrStatus("waiting", "等待扫码");

        long deadline = System.currentTimeMillis() + QR_TOTAL_CAP_MS;
        while (!qrCancelled && System.currentTimeMillis() < deadline) {
            HttpResult polled = httpGet(QR_POLL_API + "?qrcode_key=" + qrcodeKey, null);
            if (polled.status == 412) {
                qrStatus("error", "B站风控拦截（412），请稍后再试");
                return;
            }
            JSONObject pollPayload = parseJsonBody(polled);
            JSONObject pollData = pollPayload.optJSONObject("data");
            int code = pollData == null ? -1 : pollData.optInt("code", -1);
            if (code == 86101) {
                qrStatus("waiting", "等待扫码");
            } else if (code == 86090) {
                qrStatus("scanned", "已扫码，请在手机上确认");
            } else if (code == 86038) {
                qrStatus("expired", "二维码已过期，请重新获取");
                return;
            } else if (code == 0) {
                finishQrLogin(polled);
                return;
            } else {
                qrStatus("error", "扫码登录失败（code " + code + "）");
                return;
            }
            if (!sleepCheckingCancel(QR_POLL_INTERVAL_MS, true)) return;
        }
        if (!qrCancelled) qrStatus("expired", "二维码已过期，请重新获取");
    }

    private void finishQrLogin(HttpResult polled) {
        Map<String, String> cookies = parseSetCookies(polled.headers);
        String sessdata = cookies.get("SESSDATA");
        if (sessdata == null || sessdata.isEmpty()) {
            qrStatus("error", "登录成功但未获取到 SESSDATA 凭证");
            return;
        }
        String jct = cookies.getOrDefault("bili_jct", "");
        String dedeUserId = cookies.getOrDefault("DedeUserID", "");
        String ckMd5 = cookies.getOrDefault("DedeUserID_ckMd5", "");
        long mid = parseLongSafe(dedeUserId, 0L);
        SharedPreferences.Editor editor = prefs().edit()
                .putString(PREF_SESSDATA, sessdata)
                .putString(PREF_JCT, jct)
                .putString(PREF_UNAME, "");
        if (mid > 0) editor.putLong(PREF_MID, mid);
        if (!ckMd5.isEmpty()) editor.putString(PREF_CKMD5, ckMd5);
        editor.apply();

        // 成功后调用一次 nav 补齐 uname/mid（失败不影响登录结果）
        String uname = "";
        try {
            JSONObject nav = fetchBiliJson(NAV_API, buildCookieHeader(), false, null);
            if (nav != null) {
                long navMid = nav.optLong("mid", 0L);
                uname = nav.optString("uname", "").trim();
                SharedPreferences.Editor navEditor = prefs().edit();
                if (navMid > 0) navEditor.putLong(PREF_MID, navMid);
                if (!uname.isEmpty()) navEditor.putString(PREF_UNAME, uname);
                navEditor.apply();
            }
        } catch (Exception ignored) {
        }
        qrStatus("success", uname.isEmpty() ? "登录成功" : "登录成功：" + uname);
    }

    private void qrStatus(String state, String message) {
        eval("window.bilishelfQrStatus && window.bilishelfQrStatus("
                + JSONObject.quote(state) + "," + JSONObject.quote(message) + ")");
    }

    private String qrPngDataUrl(String text) throws Exception {
        Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
        hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M);
        hints.put(EncodeHintType.MARGIN, 1);
        hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
        BitMatrix matrix = new QRCodeWriter()
                .encode(text, BarcodeFormat.QR_CODE, QR_SIZE_PX, QR_SIZE_PX, hints);
        int width = matrix.getWidth();
        int height = matrix.getHeight();
        int[] pixels = new int[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                pixels[y * width + x] = matrix.get(x, y) ? 0xFF000000 : 0xFFFFFFFF;
            }
        }
        Bitmap bitmap = Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, buffer);
        bitmap.recycle();
        return "data:image/png;base64,"
                + Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP);
    }

    private Map<String, String> parseSetCookies(Map<String, List<String>> headers) {
        Map<String, String> cookies = new LinkedHashMap<>();
        if (headers == null) return cookies;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            String name = entry.getKey();
            if (name == null || !name.equalsIgnoreCase("Set-Cookie") || entry.getValue() == null) {
                continue;
            }
            for (String header : entry.getValue()) {
                if (header == null) continue;
                int semicolon = header.indexOf(';');
                String pair = semicolon >= 0 ? header.substring(0, semicolon) : header;
                int equals = pair.indexOf('=');
                if (equals <= 0) continue;
                cookies.put(pair.substring(0, equals).trim(), pair.substring(equals + 1).trim());
            }
        }
        return cookies;
    }

    // ------------------------------------------------------------------
    // 收藏夹同步
    // ------------------------------------------------------------------

    void syncFavorites() {
        syncFavorites(null);
    }

    /** v1.5.0：syncFavorites(scopeJson) 新重载；null/空串为全量，旧无参调用保持全量。 */
    void syncFavorites(String scopeJson) {
        JSONArray requestedScope = null;
        if (scopeJson != null && !scopeJson.trim().isEmpty()) {
            try {
                JSONObject scope = new JSONObject(scopeJson);
                if (scope.has("mediaIds") && !scope.isNull("mediaIds")) {
                    Object raw = scope.opt("mediaIds");
                    if (!(raw instanceof JSONArray)) throw new IOException("mediaIds 必须是数组");
                    JSONArray ids = (JSONArray) raw;
                    if (ids.length() > 0) {
                        java.util.LinkedHashSet<Long> unique = new java.util.LinkedHashSet<>();
                        for (int i = 0; i < ids.length(); i++) {
                            Object value = ids.opt(i);
                            long id = value instanceof Number ? ((Number) value).longValue() : 0L;
                            if (id > 0) unique.add(id);
                        }
                        if (unique.isEmpty()) throw new IOException("未包含有效的收藏夹");
                        requestedScope = new JSONArray();
                        for (Long id : unique) requestedScope.put(id);
                    }
                }
            } catch (Exception error) {
                syncDoneFailure("同步范围无效：" + messageOf(error), false);
                return;
            }
        }
        startSync(false, requestedScope);
    }

    void syncResume() {
        if (syncRunning.get()) {
            synchronized (syncLock) {
                syncManualPause = false;
                if ("paused".equals(syncPhase) || "waiting".equals(syncPhase)) {
                    syncPhase = "running";
                    syncNextRunAt = 0L;
                }
                syncLock.notifyAll();
            }
            writeCheckpoint();
            emitSyncState("继续同步");
            return;
        }
        startSync(true, null);
    }

    private void startSync(boolean resume, JSONArray requestedScope) {
        if (!syncRunning.compareAndSet(false, true)) {
            syncDoneFailure("同步正在进行中", false);
            return;
        }
        syncCancelled = false;
        syncStopRequested = false;
        syncManualPause = false;
        new Thread(() -> {
            try {
                runSync(resume, requestedScope);
            } catch (Exception error) {
                synchronized (syncLock) {
                    syncPhase = "error";
                    syncLastError = messageOf(error);
                }
                writeCheckpoint();
                syncDoneFailure(messageOf(error), isRisk(error));
            } finally {
                syncRunning.set(false);
                synchronized (syncLock) {
                    syncLock.notifyAll();
                }
            }
        }, "bili-sync").start();
    }

    void syncPause() {
        synchronized (syncLock) {
            if (!syncRunning.get()) return;
            syncManualPause = true;
            syncPhase = "paused";
            syncNextRunAt = 0L;
            syncLock.notifyAll();
        }
        writeCheckpoint();
        emitSyncState("已暂停，可手动继续");
    }

    void syncStop() {
        syncStopRequested = true;
        synchronized (syncLock) {
            syncLock.notifyAll();
        }
    }

    void syncCancel() {
        syncCancelled = true;
        syncStopRequested = true;
        synchronized (syncLock) {
            syncLock.notifyAll();
        }
    }

    String syncStatus() {
        synchronized (syncLock) {
            try {
                boolean checkpointExists = prefs().contains(PREF_SYNC_CHECKPOINT);
                String phase = syncPhase;
                if (!syncRunning.get() && checkpointExists && "idle".equals(phase)) {
                    JSONObject cp = readCheckpoint();
                    if (cp != null) phase = cp.optString("phase", "stopped");
                }
                JSONObject status = new JSONObject();
                status.put("phase", phase);
                status.put("running", syncRunning.get());
                status.put("paused", "paused".equals(phase));
                status.put("manualPaused", syncManualPause);
                status.put("folderIndex", syncFolderIndex);
                status.put("folderTotal", syncFolderTotal);
                status.put("videosProcessed", syncVideosProcessed);
                status.put("currentFolderTitle", syncFolderTitle);
                status.put("nextRunAt", syncNextRunAt > 0 ? syncNextRunAt : JSONObject.NULL);
                status.put("riskCount", syncRiskCount);
                status.put("retryAttempt", syncRetryAttempt);
                status.put("lastError", syncLastError == null ? JSONObject.NULL : syncLastError);
                JSONArray scopeIds = new JSONArray();
                for (int i = 0; i < cpOrder.length(); i++) scopeIds.put(cpOrder.optLong(i, 0L));
                if (scopeIds.length() == 0 && !syncRunning.get() && checkpointExists) {
                    JSONObject cp = readCheckpoint();
                    JSONArray saved = cp == null ? null : cp.optJSONArray("scopeMediaIds");
                    if (saved == null && cp != null) saved = cp.optJSONArray("folderOrder");
                    if (saved != null) {
                        for (int i = 0; i < saved.length(); i++) scopeIds.put(saved.optLong(i, 0L));
                    }
                }
                status.put("scopeMediaIds", scopeIds);
                status.put("sessionId", syncSessionId == null ? JSONObject.NULL : syncSessionId);
                status.put("checkpointExists", checkpointExists);
                return status.toString();
            } catch (Exception error) {
                return "{\"phase\":\"idle\",\"running\":false,\"checkpointExists\":false}";
            }
        }
    }

    /** 网页单页落库成功后确认；断点此刻才推进，进程死亡不丢已确认进度。 */
    void syncPageAck(String json) {
        try {
            JSONObject ack = new JSONObject(json);
            synchronized (syncLock) {
                if (syncSessionId == null
                        || !syncSessionId.equals(ack.optString("sessionId"))
                        || ack.optInt("folderIndex", -1) != ackFolderIndex
                        || ack.optInt("page", -1) != ackPage) {
                    return;
                }
                if (pendingFolderComplete) {
                    cpCompleted.add(cpOrder.optLong(ackFolderIndex, 0L));
                    cpFolderIndex = ackFolderIndex + 1;
                    cpPage = 1;
                    cpSeen.clear();
                } else {
                    cpPage = ackPage + 1;
                    cpSeen.addAll(pendingSeen);
                }
                acked = true;
                syncLock.notifyAll();
            }
            writeCheckpoint();
        } catch (Exception ignored) {
        }
    }

    /** 网页落库失败：记错误并跳过该收藏夹，避免死循环。 */
    void syncPageFail(String json) {
        try {
            JSONObject fail = new JSONObject(json);
            synchronized (syncLock) {
                if (syncSessionId == null
                        || !syncSessionId.equals(fail.optString("sessionId"))
                        || fail.optInt("folderIndex", -1) != ackFolderIndex
                        || fail.optInt("page", -1) != ackPage) {
                    return;
                }
                JSONObject errorJson = new JSONObject();
                errorJson.put("folder", syncFolderTitle);
                errorJson.put("message", fail.optString("message", "落库失败"));
                cpSummary.optJSONArray("errors").put(errorJson);
                cpCompleted.add(cpOrder.optLong(ackFolderIndex, 0L));
                cpFolderIndex = ackFolderIndex + 1;
                cpPage = 1;
                cpSeen.clear();
                acked = true;
                syncLock.notifyAll();
            }
            writeCheckpoint();
        } catch (Exception ignored) {
        }
    }

    private JSONObject readCheckpoint() {
        try {
            String raw = prefs().getString(PREF_SYNC_CHECKPOINT, "");
            if (raw == null || raw.isEmpty()) return null;
            return new JSONObject(raw);
        } catch (Exception error) {
            return null;
        }
    }

    private void clearCheckpoint() {
        prefs().edit().remove(PREF_SYNC_CHECKPOINT).apply();
    }

    private void writeCheckpoint() {
        synchronized (syncLock) {
            try {
                JSONObject cp = new JSONObject();
                cp.put("sessionId", syncSessionId);
                cp.put("folderOrder", cpOrder);
                cp.put("folderTitles", cpTitles);
                cp.put("scopeMediaIds", cpOrder);
                cp.put("folderIndex", cpFolderIndex);
                cp.put("page", cpPage);
                cp.put("videosProcessed", syncVideosProcessed);
                cp.put("seenBvids", new JSONArray(cpSeen));
                cp.put("completedFolderIds", new JSONArray(cpCompleted));
                cp.put("riskCount", syncRiskCount);
                cp.put("retryAttempt", syncRetryAttempt);
                cp.put("phase", syncPhase);
                cp.put("nextRunAt", syncNextRunAt);
                cp.put("manualPaused", syncManualPause);
                cp.put("summary", cpSummary);
                cp.put("savedAt", System.currentTimeMillis());
                prefs().edit().putString(PREF_SYNC_CHECKPOINT, cp.toString()).apply();
            } catch (Exception ignored) {
            }
        }
    }

    private JSONObject newSummary() {
        JSONObject summary = new JSONObject();
        try {
            summary.put("folders", 0);
            summary.put("videos", 0);
            summary.put("folderItems", 0);
            summary.put("invalidVideos", 0);
            summary.put("skippedMissingBvid", 0);
            summary.put("errors", new JSONArray());
        } catch (Exception ignored) {
        }
        return summary;
    }

    private void restoreCheckpoint(JSONObject cp) {
        synchronized (syncLock) {
            syncSessionId = cp.optString("sessionId", null);
            cpOrder = cp.optJSONArray("folderOrder") == null ? new JSONArray() : cp.optJSONArray("folderOrder");
            cpTitles = cp.optJSONArray("folderTitles") == null ? new JSONArray() : cp.optJSONArray("folderTitles");
            cpFolderIndex = cp.optInt("folderIndex", 0);
            cpPage = Math.max(1, cp.optInt("page", 1));
            syncVideosProcessed = cp.optInt("videosProcessed", 0);
            cpSeen.clear();
            JSONArray seen = cp.optJSONArray("seenBvids");
            if (seen != null) {
                for (int i = 0; i < seen.length(); i++) cpSeen.add(seen.optString(i, ""));
            }
            cpCompleted.clear();
            JSONArray done = cp.optJSONArray("completedFolderIds");
            if (done != null) {
                for (int i = 0; i < done.length(); i++) cpCompleted.add(done.optLong(i, 0L));
            }
            syncRiskCount = cp.optInt("riskCount", 0);
            syncRetryAttempt = cp.optInt("retryAttempt", 0);
            cpSummary = cp.optJSONObject("summary") == null ? newSummary() : cp.optJSONObject("summary");
            if (cpSummary.optJSONArray("errors") == null) {
                try {
                    cpSummary.put("errors", new JSONArray());
                } catch (Exception ignored) {
                }
            }
            syncManualPause = cp.optBoolean("manualPaused", false);
            syncPhase = cp.optString("phase", "stopped");
            syncNextRunAt = cp.optLong("nextRunAt", 0L);
            syncFolderTotal = cpOrder.length();
            syncFolderIndex = cpFolderIndex;
            syncFolderTitle = cpTitles.optString(cpFolderIndex, "");
            syncLastError = null;
        }
    }

    /** 暂停/退避/停止门；返回 false 表示应退出同步循环。风控暂停后仅等待手动继续。 */
    private boolean syncGate() {
        synchronized (syncLock) {
            while (true) {
                if (syncCancelled || syncStopRequested) return false;
                // paused（风控/手动）一律等待手动继续；waiting（瞬态）到点自动重试
                if (syncManualPause || "paused".equals(syncPhase)) {
                    waitSyncLock();
                    continue;
                }
                if ("waiting".equals(syncPhase) && syncNextRunAt > System.currentTimeMillis()) {
                    waitSyncLock();
                    continue;
                }
                syncPhase = "running";
                syncNextRunAt = 0L;
                return true;
            }
        }
    }

    private void waitSyncLock() {
        try {
            syncLock.wait(200);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        }
    }

    private boolean syncSleep(long millis) {
        long deadline = System.currentTimeMillis() + millis;
        while (System.currentTimeMillis() < deadline) {
            if (syncCancelled || syncStopRequested) return false;
            synchronized (syncLock) {
                if (syncManualPause || "paused".equals(syncPhase)
                        || ("waiting".equals(syncPhase) && syncNextRunAt > System.currentTimeMillis())) {
                    if (!syncGate()) return false;
                }
            }
            try {
                Thread.sleep(Math.min(100, Math.max(1, deadline - System.currentTimeMillis())));
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return !(syncCancelled || syncStopRequested);
    }

    private long transientBackoffMs(int previousAttempt) {
        long base = TRANSIENT_BASE_MS * (1L << Math.min(previousAttempt, 8));
        long capped = Math.min(base, TRANSIENT_CAP_MS);
        return (long) (capped * (0.75 + random.nextDouble() * 0.5));
    }

    private String classifyFailure(Throwable error) {
        if (isRisk(error)) return "risk";
        String message = messageOf(error).toLowerCase(Locale.ROOT);
        if (error instanceof IOException && (message.contains("timeout") || message.contains("timed out")
                || message.contains("network") || message.contains("unable to resolve")
                || message.contains("connection") || message.contains("reset") || message.contains("eof")
                || message.contains("ssl") || message.contains("408") || message.contains("429")
                || message.contains("http 5"))) {
            return "transient";
        }
        return "permanent";
    }

    private void enterBackoff(String kind, String message) {
        synchronized (syncLock) {
            if ("risk".equals(kind)) {
                // 与插件原版一致：风控只暂停并保留断点，由用户手动继续，不自动续跑
                syncRiskCount++;
                syncPhase = "paused";
                syncNextRunAt = 0L;
                syncLastError = message;
            } else {
                long now = System.currentTimeMillis();
                syncNextRunAt = now + transientBackoffMs(syncRetryAttempt);
                syncRetryAttempt++;
                syncPhase = "waiting";
                syncLastError = message;
            }
        }
        writeCheckpoint();
        emitSyncState("risk".equals(kind) ? message + "（已暂停，请稍后手动继续）" : message);
    }

    private JSONObject fetchMetaGated(String url, String cookie, long[] throttle) throws Exception {
        while (true) {
            if (!syncGate()) throw new IOException("同步已停止");
            try {
                return fetchBiliJson(url, cookie, false, throttle);
            } catch (Exception error) {
                if ("permanent".equals(classifyFailure(error))) throw error;
                enterBackoff(classifyFailure(error), messageOf(error));
            }
        }
    }

    private boolean awaitSyncAck() {
        synchronized (syncLock) {
            acked = false;
            long deadline = System.currentTimeMillis() + ACK_TIMEOUT_MS;
            while (!acked) {
                if (syncCancelled || syncStopRequested) return false;
                if (System.currentTimeMillis() >= deadline) return false;
                waitSyncLock();
            }
            return true;
        }
    }

    private void runSync(boolean resume, JSONArray requestedScope) throws Exception {
        String sessdata = prefs().getString(PREF_SESSDATA, "");
        if (sessdata == null || sessdata.isEmpty()) {
            syncDoneFailure("未登录", false);
            return;
        }
        String cookie = buildCookieHeader();
        long[] throttle = {0L};
        JSONObject cp = resume ? readCheckpoint() : null;
        if (resume && cp == null) {
            syncDoneFailure("没有可继续的同步断点", false);
            return;
        }
        if (cp != null) {
            restoreCheckpoint(cp);
            // 用户明确点“继续上次同步”时，恢复后必须立即放行；不能把断点里的
            // paused/manualPaused/waiting 状态原样带进新线程，否则 syncGate 会一直等待。
            synchronized (syncLock) {
                syncManualPause = false;
                syncPhase = "running";
                syncNextRunAt = 0L;
            }
            writeCheckpoint();
        } else {
            synchronized (syncLock) {
                syncSessionId = java.util.UUID.randomUUID().toString();
                cpOrder = new JSONArray();
                cpTitles = new JSONArray();
                cpFolderIndex = 0;
                cpPage = 1;
                cpSeen.clear();
                cpCompleted.clear();
                cpSummary = newSummary();
                syncVideosProcessed = 0;
                syncRiskCount = 0;
                syncRetryAttempt = 0;
                syncLastError = null;
                syncPhase = "running";
                syncNextRunAt = 0L;
            }
            emitSyncState("正在验证登录状态");
            JSONObject nav = fetchMetaGated(NAV_API, cookie, throttle);
            long mid = nav == null ? 0L : nav.optLong("mid", 0L);
            if (nav == null || !nav.optBoolean("isLogin", false) || mid <= 0) {
                syncDoneFailure("登录已失效，请重新扫码登录", false);
                return;
            }
            String uname = nav.optString("uname", "").trim();
            prefs().edit().putLong(PREF_MID, mid).putString(PREF_UNAME, uname).apply();
            emitSyncState("正在获取收藏夹列表");
                JSONObject folderData = fetchMetaGated(FOLDERS_API + "?up_mid=" + mid, cookie, throttle);
                JSONArray list = folderData == null ? null : folderData.optJSONArray("list");
                if (list == null) {
                    synchronized (syncLock) {
                        syncPhase = "error";
                        syncLastError = "获取收藏夹列表失败，请稍后重试";
                    }
                    clearCheckpoint();
                    syncDoneFailure("获取收藏夹列表失败，请稍后重试", false);
                    return;
                }
                java.util.LinkedHashSet<Long> allowedIds = null;
            if (requestedScope != null) {
                allowedIds = new java.util.LinkedHashSet<>();
                for (int i = 0; i < requestedScope.length(); i++) {
                    long id = requestedScope.optLong(i, 0L);
                    if (id > 0) allowedIds.add(id);
                }
            }
            synchronized (syncLock) {
                if (list != null) {
                    for (int i = 0; i < list.length(); i++) {
                        JSONObject item = list.optJSONObject(i);
                        if (item == null) continue;
                        long remoteId = item.optLong("id", 0L);
                        if (remoteId <= 0) remoteId = item.optLong("media_id", 0L);
                        String title = item.optString("title", "").trim();
                        if (remoteId <= 0 || title.isEmpty()) continue;
                        if (allowedIds != null && !allowedIds.contains(remoteId)) continue;
                        cpOrder.put(remoteId);
                        cpTitles.put(title);
                    }
                }
                syncFolderTotal = cpOrder.length();
            }
            if (requestedScope != null && cpOrder.length() == 0) {
                synchronized (syncLock) {
                    syncPhase = "error";
                    syncLastError = "所选收藏夹已不在账号中，请刷新列表后重试";
                }
                clearCheckpoint();
                syncDoneFailure("所选收藏夹已不在账号中，请刷新列表后重试", false);
                return;
            }
            writeCheckpoint();
        }
        synchronized (syncLock) {
            syncFolderTotal = cpOrder.length();
        }
        emitSyncState(resume ? "从断点继续同步" : "开始同步");
        int cooldownMark = syncVideosProcessed / COOLDOWN_EVERY_VIDEOS;
        boolean stopped = false;

        outer:
        while (true) {
            int folderIndex;
            long remoteId;
            String title;
            synchronized (syncLock) {
                while (cpFolderIndex < cpOrder.length()
                        && cpCompleted.contains(cpOrder.optLong(cpFolderIndex, 0L))) {
                    cpFolderIndex++;
                    cpPage = 1;
                    cpSeen.clear();
                }
                if (cpFolderIndex >= cpOrder.length()) break;
                folderIndex = cpFolderIndex;
                remoteId = cpOrder.optLong(folderIndex, 0L);
                title = cpTitles.optString(folderIndex, "");
                syncFolderIndex = folderIndex + 1;
                syncFolderTitle = title;
            }
            emitSyncState("正在同步：" + title);
            boolean folderComplete = false;
            boolean folderSkipped = false;
            int page = 1;
            while (!folderComplete && !folderSkipped) {
                if (!syncGate()) {
                    stopped = true;
                    break outer;
                }
                synchronized (syncLock) {
                    page = cpPage;
                }
                String url = RESOURCE_API + "?media_id=" + remoteId
                        + "&pn=" + page + "&ps=" + PAGE_SIZE
                        + "&keyword=&order=mtime&type=0&tid=0&platform=web";
                JSONObject pageData;
                try {
                    // folderVideos 阶段不重试：风控/瞬态进入退避门，永久错误跳过该夹
                    pageData = fetchBiliJson(url, cookie, true, throttle);
                } catch (Exception error) {
                    String kind = classifyFailure(error);
                    if ("permanent".equals(kind)) {
                        synchronized (syncLock) {
                            try {
                                JSONObject errorJson = new JSONObject();
                                errorJson.put("folder", title);
                                errorJson.put("message", messageOf(error));
                                cpSummary.optJSONArray("errors").put(errorJson);
                            } catch (Exception ignored) {
                            }
                            cpCompleted.add(remoteId);
                            cpFolderIndex = folderIndex + 1;
                            cpPage = 1;
                            cpSeen.clear();
                        }
                        writeCheckpoint();
                        folderSkipped = true;
                        break;
                    }
                    enterBackoff(kind, messageOf(error));
                    continue;
                }
                JSONArray medias = pageData == null ? null : pageData.optJSONArray("medias");
                if (medias == null || medias.length() == 0) {
                    folderComplete = true;
                    break;
                }
                JSONArray videosJson = new JSONArray();
                JSONArray entriesJson = new JSONArray();
                java.util.List<String> pageSeen = new ArrayList<>();
                int invalidDelta = 0;
                int skippedDelta = 0;
                boolean pageRisk = false;
                for (int mediaIndex = 0; mediaIndex < medias.length(); mediaIndex++) {
                    JSONObject media = medias.optJSONObject(mediaIndex);
                    if (media == null) continue;
                    String bvid = media.optString("bvid", "").trim();
                    if (bvid.isEmpty()) bvid = media.optString("bv_id", "").trim();
                    if (bvid.isEmpty()) {
                        long aid = media.optLong("id", 0L);
                        if (aid <= 0) aid = media.optLong("aid", 0L);
                        if (aid > 0) {
                            try {
                                JSONObject detail = fetchBiliJson(
                                        VIEW_API + "?aid=" + aid, cookie, true, throttle);
                                if (detail != null) bvid = detail.optString("bvid", "").trim();
                            } catch (Exception error) {
                                if (isRisk(error)) {
                                    enterBackoff("risk", messageOf(error));
                                    pageRisk = true;
                                    break;
                                }
                            }
                        }
                    }
                    // 网页 validateData 要求 bvid 匹配 ^BV[0-9A-Za-z]+$
                    if (!bvid.matches("BV[0-9A-Za-z]+")) {
                        skippedDelta++;
                        continue;
                    }
                    long timestamp = System.currentTimeMillis();
                    long pubtime = media.optLong("pubtime", 0L);
                    Long publishAt = pubtime > 0 ? pubtime * 1000L : null;
                    long favTime = media.optLong("fav_time", 0L);
                    Long favoriteAt = favTime > 0 ? favTime * 1000L : null;
                    long addedAt = favTime > 0
                            ? favTime * 1000L
                            : FAV_ORDER_FALLBACK_BASE_MS
                                    - ((long) (page - 1) * PAGE_SIZE + mediaIndex);
                    String videoTitle = media.optString("title", "").trim();
                    if (videoTitle.isEmpty()) videoTitle = bvid;
                    JSONObject upper = media.optJSONObject("upper");
                    String uploader = upper == null ? "" : upper.optString("name", "").trim();
                    if (uploader.isEmpty()) uploader = "Unknown uploader";
                    long upperMid = upper == null ? 0L : upper.optLong("mid", 0L);
                    String spaceUrl = upperMid > 0 ? "https://space.bilibili.com/" + upperMid : "";
                    boolean invalid = media.optInt("attr", 0) > 0
                            || videoTitle.contains("已失效视频") || videoTitle.contains("视频失效");
                    JSONObject video = new JSONObject();
                    video.put("bvid", bvid);
                    video.put("title", videoTitle);
                    video.put("coverUrl", normalizeCoverUrl(media.optString("cover", "")));
                    video.put("uploader", uploader);
                    video.put("uploaderSpaceUrl", spaceUrl);
                    video.put("description", media.optString("intro", "").trim());
                    video.put("publishAt", publishAt == null ? JSONObject.NULL : publishAt);
                    video.put("publishAtText", formatTime(publishAt));
                    video.put("favoriteAt", favoriteAt == null ? JSONObject.NULL : favoriteAt);
                    video.put("favoriteAtText", formatTime(favoriteAt));
                    video.put("bvidUrl", BILI_ORIGIN + "/video/" + bvid + "/");
                    video.put("isInvalid", invalid);
                    video.put("deletedAt", JSONObject.NULL);
                    video.put("updatedAt", timestamp);
                    videosJson.put(video);
                    JSONObject entry = new JSONObject();
                    entry.put("bvid", bvid);
                    entry.put("addedAt", addedAt);
                    entry.put("addedAtText", formatTime(addedAt));
                    entriesJson.put(entry);
                    pageSeen.add(bvid);
                    if (invalid) invalidDelta++;
                }
                if (pageRisk) {
                    if (!syncGate()) {
                        stopped = true;
                        break outer;
                    }
                    continue;
                }
                synchronized (syncLock) {
                    syncVideosProcessed += videosJson.length();
                    cpSummary.put("videos", cpSummary.optInt("videos", 0) + videosJson.length());
                    cpSummary.put("folderItems", cpSummary.optInt("folderItems", 0) + entriesJson.length());
                    cpSummary.put("invalidVideos", cpSummary.optInt("invalidVideos", 0) + invalidDelta);
                    cpSummary.put("skippedMissingBvid",
                            cpSummary.optInt("skippedMissingBvid", 0) + skippedDelta);
                }
                emitSyncPage(folderIndex, page, remoteId, title, videosJson, entriesJson,
                        false, null, pageSeen);
                if (!awaitSyncAck()) {
                    if (syncCancelled || syncStopRequested) {
                        stopped = true;
                        break outer;
                    }
                    enterBackoff("transient", "网页落库未确认，重试本页");
                    continue;
                }
                synchronized (syncLock) {
                    syncRetryAttempt = Math.max(0, syncRetryAttempt - 1);
                    syncRiskCount = Math.max(0, syncRiskCount - 1);
                }
                boolean hasMore;
                if (pageData.has("has_more")) {
                    hasMore = pageData.optBoolean("has_more", false);
                } else {
                    JSONObject info = pageData.optJSONObject("info");
                    long total = info == null ? 0L : info.optLong("media_count", 0L);
                    hasMore = total > 0 ? (long) page * PAGE_SIZE < total
                            : medias.length() >= PAGE_SIZE;
                }
                if (!hasMore) {
                    folderComplete = true;
                    break;
                }
                emitSyncState("正在同步第 " + (page + 1) + " 页：" + title);
                if (!syncSleep(PAGE_GAP_MS + random.nextInt(PAGE_GAP_JITTER_MS))) {
                    stopped = true;
                    break outer;
                }
                int newMark = syncVideosProcessed / COOLDOWN_EVERY_VIDEOS;
                if (newMark > cooldownMark) {
                    cooldownMark = newMark;
                    if (!syncSleep(COOLDOWN_MS + random.nextInt(COOLDOWN_JITTER_MS))) {
                        stopped = true;
                        break outer;
                    }
                }
            }
            if (folderSkipped) {
                if (!syncSleep(FOLDER_GAP_MS + random.nextInt(FOLDER_GAP_JITTER_MS))) {
                    stopped = true;
                    break outer;
                }
                continue;
            }
            if (folderComplete) {
                while (true) {
                    JSONArray seenArray;
                    synchronized (syncLock) {
                        seenArray = new JSONArray(cpSeen);
                    }
                    emitSyncPage(folderIndex, page, remoteId, title, new JSONArray(), new JSONArray(),
                            true, seenArray, null);
                    if (awaitSyncAck()) break;
                    if (syncCancelled || syncStopRequested) {
                        stopped = true;
                        break outer;
                    }
                    enterBackoff("transient", "网页落库未确认，重试夹完成确认");
                    if (!syncGate()) {
                        stopped = true;
                        break outer;
                    }
                }
                synchronized (syncLock) {
                    cpCompleted.add(remoteId);
                    cpSummary.put("folders", cpSummary.optInt("folders", 0) + 1);
                    cpFolderIndex = folderIndex + 1;
                    cpPage = 1;
                    cpSeen.clear();
                }
                writeCheckpoint();
                if (cpFolderIndex < cpOrder.length()
                        && !syncSleep(FOLDER_GAP_MS + random.nextInt(FOLDER_GAP_JITTER_MS))) {
                    stopped = true;
                    break outer;
                }
            }
        }

        if (syncCancelled) {
            clearCheckpoint();
            synchronized (syncLock) {
                syncPhase = "idle";
                syncSessionId = null;
            }
            syncDoneFailure("已取消同步", false);
            return;
        }
        if (stopped || syncStopRequested) {
            synchronized (syncLock) {
                syncPhase = "stopped";
            }
            writeCheckpoint();
            emitSyncState("同步已停止，断点已保留");
            try {
                JSONObject result = new JSONObject();
                result.put("ok", false);
                result.put("error", "同步已停止");
                result.put("stopped", true);
                eval("window.bilishelfSyncDone && window.bilishelfSyncDone("
                        + JSONObject.quote(result.toString()) + ")");
            } catch (Exception ignored) {
            }
            return;
        }
        synchronized (syncLock) {
            syncPhase = "done";
        }
        clearCheckpoint();
        try {
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("sessionId", syncSessionId);
            result.put("summary", cpSummary);
            eval("window.bilishelfSyncDone && window.bilishelfSyncDone("
                    + JSONObject.quote(result.toString()) + ")");
        } catch (Exception ignored) {
        }
    }

    private void emitSyncPage(int folderIndex, int page, long remoteId, String title,
                              JSONArray videos, JSONArray entries, boolean folderComplete,
                              JSONArray seenBvids, java.util.List<String> pageSeen) {
        try {
            JSONObject payload = new JSONObject();
            synchronized (syncLock) {
                payload.put("sessionId", syncSessionId);
                ackFolderIndex = folderIndex;
                ackPage = page;
                pendingFolderComplete = folderComplete;
                pendingSeen = pageSeen == null ? new ArrayList<>() : pageSeen;
            }
            payload.put("folderRemoteId", remoteId);
            payload.put("folderTitle", title);
            payload.put("folderIndex", folderIndex);
            payload.put("page", page);
            JSONObject folder = new JSONObject();
            folder.put("remoteMediaId", remoteId);
            folder.put("name", title);
            folder.put("sortOrder", folderIndex + 1);
            payload.put("folder", folder);
            payload.put("videos", videos);
            payload.put("entries", entries);
            payload.put("folderComplete", folderComplete);
            if (seenBvids != null) payload.put("seenBvids", seenBvids);
            eval("window.bilishelfSyncPage && window.bilishelfSyncPage("
                    + JSONObject.quote(payload.toString()) + ")");
        } catch (Exception ignored) {
        }
    }

    private void emitSyncState(String message) {
        try {
            JSONObject progress = new JSONObject();
            synchronized (syncLock) {
                progress.put("phase", syncPhase);
                progress.put("folderIndex", syncFolderIndex);
                progress.put("folderTotal", syncFolderTotal);
                progress.put("videosProcessed", syncVideosProcessed);
                progress.put("message", message);
                progress.put("currentFolderTitle", syncFolderTitle);
                progress.put("nextRunAt", syncNextRunAt > 0 ? syncNextRunAt : JSONObject.NULL);
                progress.put("riskCount", syncRiskCount);
                progress.put("retryAttempt", syncRetryAttempt);
                progress.put("lastError", syncLastError == null ? JSONObject.NULL : syncLastError);
                progress.put("manualPaused", syncManualPause);
            }
            eval("window.bilishelfSyncProgress && window.bilishelfSyncProgress("
                    + JSONObject.quote(progress.toString()) + ")");
        } catch (Exception ignored) {
        }
    }

    private void syncDoneFailure(String error, boolean riskBlocked) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("error", error);
            result.put("riskBlocked", riskBlocked);
            eval("window.bilishelfSyncDone && window.bilishelfSyncDone("
                    + JSONObject.quote(result.toString()) + ")");
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------
    // HTTP 与节流（参照 fetchBiliJsonByExtension / throttleBiliRequest）
    // ------------------------------------------------------------------

    static final class HttpResult {
        int status;
        String body;
        Map<String, List<String>> headers;
    }

    /** 412／风控专用异常，遇到即停止，不重试。 */
    private static final class RiskException extends IOException {
        RiskException(String message) {
            super(message);
        }
    }

    HttpResult httpGet(String url, String cookie) throws IOException {
        URL current = new URL(url);
        // 手动跟随重定向，确保每一跳都是 https 且属于 B站域名
        for (int hop = 0; hop < 5; hop++) {
            String host = current.getHost().toLowerCase(Locale.ROOT);
            if (!"https".equalsIgnoreCase(current.getProtocol())
                    || !host.matches("(^|\\.)bilibili\\.com$")) {
                throw new IOException("B站接口链接必须是 https 且属于 bilibili.com");
            }
            HttpURLConnection connection = (HttpURLConnection) current.openConnection();
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("GET");
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/json, text/plain, */*");
            connection.setRequestProperty("Referer", BILI_ORIGIN + "/");
            connection.setRequestProperty("Origin", BILI_ORIGIN);
            connection.setRequestProperty("User-Agent", USER_AGENT);
            if (cookie != null && !cookie.isEmpty()) {
                connection.setRequestProperty("Cookie", cookie);
            }
            try {
                int status = connection.getResponseCode();
                if (status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == 303 || status == 307 || status == 308) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new IOException("B站接口重定向缺少目标地址");
                    current = new URL(current, location);
                    continue;
                }
                InputStream input = status >= 400
                        ? connection.getErrorStream() : connection.getInputStream();
                String body = "";
                if (input != null) {
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    int total = 0;
                    int read;
                    while ((read = input.read(chunk)) != -1) {
                        total += read;
                        if (total > MAX_BODY_BYTES) throw new IOException("B站接口响应过大");
                        buffer.write(chunk, 0, read);
                    }
                    input.close();
                    body = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
                }
                HttpResult result = new HttpResult();
                result.status = status;
                result.body = body;
                result.headers = connection.getHeaderFields();
                return result;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("B站接口重定向次数过多");
    }

    private JSONObject parseJsonBody(HttpResult result) throws IOException {
        try {
            return new JSONObject(result.body);
        } catch (Exception error) {
            throw new IOException("B站接口返回了无效 JSON（HTTP " + result.status + "）");
        }
    }

    /**
     * meta 阶段最多 3 次尝试＋小退避；folderVideos 阶段仅 1 次。
     * throttle 为单工作线程的下次可请求时间戳（null 表示不节流）。
     */
    private JSONObject fetchBiliJson(String url, String cookie, boolean pageStage,
                                     long[] throttle) throws IOException {
        int maxAttempts = pageStage ? 1 : 3;
        IOException lastError = null;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                throttleRequest(pageStage, throttle);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IOException("请求已中断");
            }
            HttpResult result;
            try {
                result = httpGet(url, cookie);
            } catch (IOException error) {
                lastError = error;
                if (attempt < maxAttempts) {
                    backoff(attempt);
                    continue;
                }
                throw error;
            }
            if (result.status == 412) {
                throw new RiskException("B站接口请求失败（412）");
            }
            if (result.status != 200) {
                lastError = new IOException("B站接口请求失败（HTTP " + result.status + "）");
                if (attempt < maxAttempts && isRetryableStatus(result.status)) {
                    backoff(attempt);
                    continue;
                }
                throw lastError;
            }
            JSONObject payload;
            try {
                payload = new JSONObject(result.body);
            } catch (Exception error) {
                lastError = new IOException("B站接口返回了无效 JSON");
                if (attempt < maxAttempts) {
                    backoff(attempt);
                    continue;
                }
                throw lastError;
            }
            int code = payload.optInt("code", -1);
            if (code == -412) {
                throw new RiskException("B站风控拦截（-412）");
            }
            if (code != 0) {
                String message = payload.optString("message", "");
                if (message.isEmpty()) message = payload.optString("msg", "");
                if (message.isEmpty()) message = "B站接口返回错误码 " + code;
                if (looksLikeRisk(message)) throw new RiskException(message);
                lastError = new IOException(message);
                if (attempt < maxAttempts) {
                    backoff(attempt);
                    continue;
                }
                throw lastError;
            }
            return payload.optJSONObject("data");
        }
        throw lastError == null ? new IOException("B站接口请求失败") : lastError;
    }

    private void throttleRequest(boolean pageStage, long[] throttle) throws InterruptedException {
        if (throttle == null) return;
        long wait = throttle[0] - System.currentTimeMillis();
        if (wait > 0) Thread.sleep(wait);
        // folderVideos 的间隔由页间 500ms 睡眠承担，此处额外间隔为 0（与插件一致）
        throttle[0] = System.currentTimeMillis()
                + (pageStage ? 0 : META_GAP_MS + random.nextInt(META_GAP_JITTER_MS));
    }

    private void backoff(int attempt) throws IOException {
        try {
            Thread.sleep(420L * attempt + random.nextInt(240));
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IOException("请求已中断");
        }
    }

    private boolean isRetryableStatus(int status) {
        return status >= 500 || status == 408 || status == 429;
    }

    private boolean isRisk(Throwable error) {
        if (error instanceof RiskException) return true;
        return looksLikeRisk(messageOf(error));
    }

    private boolean looksLikeRisk(String message) {
        return message != null && (message.contains("412") || message.contains("风控"));
    }

    /** 可取消的睡眠；返回 false 表示已被取消。 */
    private boolean sleepCheckingCancel(long millis, boolean qr) {
        long deadline = System.currentTimeMillis() + millis;
        while (System.currentTimeMillis() < deadline) {
            if (qr ? qrCancelled : syncCancelled) return false;
            try {
                Thread.sleep(Math.min(100, Math.max(1, deadline - System.currentTimeMillis())));
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return !(qr ? qrCancelled : syncCancelled);
    }

    // ------------------------------------------------------------------
    // 字段规范化（与插件 normalizeCoverUrl / 时间口径一致）
    // ------------------------------------------------------------------

    private String normalizeCoverUrl(String input) {
        String value = input == null ? "" : input.trim();
        if (value.isEmpty()) return DEFAULT_COVER;
        if (value.startsWith("//")) return "https:" + value;
        if (value.startsWith("http://")) return "https://" + value.substring(7);
        return value;
    }

    /** UTC+8 "yyyy-MM-dd HH:mm:ss"；null → 空串。 */
    private String formatTime(Long millis) {
        if (millis == null) return "";
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("GMT+8"));
        return format.format(new Date(millis));
    }

    private long parseLongSafe(String value, long fallback) {
        try {
            return Long.parseLong(value.trim());
        } catch (Exception error) {
            return fallback;
        }
    }

    private String messageOf(Throwable error) {
        String message = error == null ? null : error.getMessage();
        return message == null || message.isEmpty() ? "B站接口请求失败" : message;
    }
}
