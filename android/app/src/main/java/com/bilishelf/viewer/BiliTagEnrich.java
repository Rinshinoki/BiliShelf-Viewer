package com.bilishelf.viewer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.Set;

/**
 * v1.3.0 官方标签批量富化：原生周期跑批器（只读，绝不向 B 站写数据）。
 * 规则逐条移植自 BiliShelf 插件 extension/entrypoints/background.ts 的 tagEnrichment
 * （常量 603-614、fetchArchiveTagNames 4730、候选 6203、调度/跑批 6332-6605）
 * 与 shared/favorites-sync-throttle.js 的 resolveFavoritesFailurePolicy /
 * resolveSuccessfulRetryAttempt。
 * Portions derived from BiliShelf (https://github.com/TLRKFXE/BiliShelf), MIT, Copyright (c) 2026 TLRK — full text in LICENSES/BiliShelf-MIT.txt.
 *
 * 库在网页 IndexedDB：网页算出候选 [{id,bvid}]（id 升序）传入，原生只负责
 * 网络抓取与周期调度；绑定落库由网页在 bilishelfTagsBatch 回调里完成。
 * 回调经 MainActivity.evalJs 在 UI 线程执行，参数为 JSONObject.quote 后的
 * JSON 字符串（网页侧 JSON.parse）。
 *
 * 线程模型：单后台线程跑批；Run 上的 volatile stop/pause 标志控制；
 * 全部会话状态由 lock 保护，tagsEnrichStatus（JavaBridge 线程）读同步快照。
 */
final class BiliTagEnrich {
    private static final String TAGS_API = "https://api.bilibili.com/x/tag/archive/tags";

    // 与插件 TAG_ENRICH_* 常量一致
    private static final int BATCH_SIZE_MIN = 1;
    private static final int BATCH_SIZE_DEFAULT = 5;
    private static final int BATCH_SIZE_MAX = 10;
    private static final int INTERVAL_SECONDS_MIN = 20;
    private static final int INTERVAL_SECONDS_DEFAULT = 20;
    private static final int INTERVAL_SECONDS_MAX = 300;
    private static final int BATCH_DELAY_JITTER_MS = 10_000;
    // 批内逐视频节流：sleep 1600 + rand(0..900)ms（background.ts 6516）
    private static final int VIDEO_GAP_MS = 1_600;
    private static final int VIDEO_GAP_JITTER_MS = 900;

    private static final Set<String> BLOCKED_SYSTEM_TAGS =
            new HashSet<>(Arrays.asList("uncategorized", "未分类"));

    private final MainActivity activity;
    private final BiliSync biliSync;
    private final Random random = new Random();
    private final Object lock = new Object();

    private static final class Candidate {
        final long id;
        final String bvid;

        Candidate(long id, String bvid) {
            this.id = id;
            this.bvid = bvid;
        }
    }

    /** 一次 start 对应一个 Run；旧 Run 被置 stop 后线程自行退出，不再触碰状态。 */
    private static final class Run {
        volatile boolean stopRequested;
        volatile boolean pauseRequested;
        final List<Candidate> candidates;
        final int batchSize;
        final int intervalSeconds;

        Run(List<Candidate> candidates, int batchSize, int intervalSeconds) {
            this.candidates = candidates;
            this.batchSize = batchSize;
            this.intervalSeconds = intervalSeconds;
        }
    }

    /** resolveFavoritesFailurePolicy 的结果。phase: paused/waiting/failed。 */
    private static final class Failure {
        final String phase;
        final long nextRunAt;
        final int attempt;
        final int riskCount;

        Failure(String phase, long nextRunAt, int attempt, int riskCount) {
            this.phase = phase;
            this.nextRunAt = nextRunAt;
            this.attempt = attempt;
            this.riskCount = riskCount;
        }
    }

    /** 带 HTTP 状态码的抓取失败（folderVideos 阶段单次尝试，不重试）。 */
    private static final class FetchError extends Exception {
        final int status;

        FetchError(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    // ---- 会话状态（全部由 lock 保护）----
    private Run currentRun;
    private String phase = "idle";
    private int total;
    private long cursorAfterVideoId;
    private long nextRunAt;
    private int retryAttempt;
    private int riskCount;
    private int tagsBound;
    private int batchSize = BATCH_SIZE_DEFAULT;
    private int intervalSeconds = INTERVAL_SECONDS_DEFAULT;
    private String lastError = "";
    private final Set<Long> okIds = new LinkedHashSet<>();
    private final Set<Long> emptyIds = new LinkedHashSet<>();
    private final Set<Long> skippedIds = new LinkedHashSet<>();

    BiliTagEnrich(MainActivity activity, BiliSync biliSync) {
        this.activity = activity;
        this.biliSync = biliSync;
    }

    // ------------------------------------------------------------------
    // 桥入口
    // ------------------------------------------------------------------

    void start(String candidatesJson, int batchSizeArg, int intervalSecondsArg) {
        List<Candidate> candidates = parseCandidates(candidatesJson);
        synchronized (lock) {
            // 重复 start：先停旧任务再重置开跑
            if (currentRun != null) {
                currentRun.stopRequested = true;
                currentRun = null;
            }
            resetStateLocked();
            batchSize = clampOrDefault(batchSizeArg, BATCH_SIZE_MIN, BATCH_SIZE_MAX,
                    BATCH_SIZE_DEFAULT);
            intervalSeconds = clampOrDefault(intervalSecondsArg, INTERVAL_SECONDS_MIN,
                    INTERVAL_SECONDS_MAX, INTERVAL_SECONDS_DEFAULT);
            if (candidates == null) {
                lastError = "候选列表不是有效 JSON";
                emitProgressLocked();
                lock.notifyAll();
                return;
            }
            total = candidates.size();
            Run run = new Run(candidates, batchSize, intervalSeconds);
            currentRun = run;
            phase = "running";
            emitProgressLocked();
            lock.notifyAll();
            new Thread(() -> {
                try {
                    runLoop(run);
                } catch (Exception error) {
                    synchronized (lock) {
                        if (run == currentRun && !run.stopRequested) {
                            phase = "paused";
                            nextRunAt = 0;
                            lastError = messageOf(error);
                            emitProgressLocked();
                        }
                    }
                }
            }, "bili-tag-enrich").start();
        }
    }

    void pause() {
        synchronized (lock) {
            if (currentRun == null || "completed".equals(phase) || "idle".equals(phase)) return;
            currentRun.pauseRequested = true;
            lock.notifyAll();
        }
    }

    void resume() {
        synchronized (lock) {
            if (currentRun == null || "completed".equals(phase) || "idle".equals(phase)) return;
            currentRun.pauseRequested = false;
            // 立即调度下一批（risk 暂停后手动 resume 也照跑）
            if ("paused".equals(phase)) phase = "waiting";
            nextRunAt = 0;
            emitProgressLocked();
            lock.notifyAll();
        }
    }

    void stop() {
        synchronized (lock) {
            if (currentRun != null) {
                currentRun.stopRequested = true;
                currentRun = null;
            }
            resetStateLocked();
            batchSize = BATCH_SIZE_DEFAULT;
            intervalSeconds = INTERVAL_SECONDS_DEFAULT;
            emitProgressLocked();
            lock.notifyAll();
        }
    }

    /** Activity 销毁时终止跑批线程（参照 biliSync.shutdown()）。 */
    void shutdown() {
        stop();
    }

    String status() {
        synchronized (lock) {
            return progressJsonLocked().toString();
        }
    }

    private void resetStateLocked() {
        phase = "idle";
        total = 0;
        cursorAfterVideoId = 0;
        nextRunAt = 0;
        retryAttempt = 0;
        riskCount = 0;
        tagsBound = 0;
        lastError = "";
        okIds.clear();
        emptyIds.clear();
        skippedIds.clear();
    }

    private static int clampOrDefault(int value, int min, int max, int fallback) {
        if (value <= 0) return fallback;
        return Math.min(max, Math.max(min, value));
    }

    private List<Candidate> parseCandidates(String candidatesJson) {
        try {
            JSONArray array = new JSONArray(candidatesJson == null ? "[]" : candidatesJson);
            LinkedHashMap<Long, Candidate> byId = new LinkedHashMap<>();
            for (int i = 0; i < array.length(); i++) {
                JSONObject item = array.optJSONObject(i);
                if (item == null) continue;
                long id = item.optLong("id", 0L);
                if (id <= 0 || byId.containsKey(id)) continue;
                byId.put(id, new Candidate(id, item.optString("bvid", "").trim()));
            }
            List<Candidate> list = new ArrayList<>(byId.values());
            list.sort((left, right) -> Long.compare(left.id, right.id));
            return list;
        } catch (Exception error) {
            return null;
        }
    }

    // ------------------------------------------------------------------
    // 跑批主循环（单后台线程）
    // ------------------------------------------------------------------

    private void runLoop(Run run) throws Exception {
        while (true) {
            if (run.stopRequested) return;
            List<Candidate> batch;
            long cursorBefore;
            synchronized (lock) {
                // 暂停门 / 等待门：pause 保留 cursor 与集合；waiting 到点自动续
                while (run == currentRun && !run.stopRequested) {
                    long now = System.currentTimeMillis();
                    if (run.pauseRequested || "paused".equals(phase)) {
                        if (!"paused".equals(phase)) {
                            phase = "paused";
                            nextRunAt = 0;
                            emitProgressLocked();
                        }
                        lock.wait();
                    } else if ("waiting".equals(phase) && nextRunAt > now) {
                        lock.wait(nextRunAt - now);
                    } else {
                        break;
                    }
                }
                if (run != currentRun || run.stopRequested) return;
                batch = pickBatchLocked(run);
                cursorBefore = cursorAfterVideoId;
                if (batch.isEmpty()) {
                    // 全部候选处理完 → completed，cursor 归 0，线程退出
                    phase = "completed";
                    cursorAfterVideoId = 0;
                    nextRunAt = 0;
                    retryAttempt = 0;
                    riskCount = 0;
                    lastError = "";
                    emitProgressLocked();
                    return;
                }
                phase = "running";
                nextRunAt = 0;
                emitProgressLocked();
            }

            String cookie = cookieHeader();
            JSONArray results = new JSONArray();
            JSONArray emptyArr = new JSONArray();
            JSONArray skippedArr = new JSONArray();
            JSONArray errors = new JSONArray();
            Failure failure = null;
            long lastProcessedId = cursorBefore;
            int terminalCount = 0;

            for (Candidate candidate : batch) {
                if (run.stopRequested) return;
                // pause：当前视频完成后停住（此处就停，保留 cursor/集合）
                if (run.pauseRequested) break;
                lastProcessedId = candidate.id;
                if (candidate.bvid.isEmpty()) {
                    synchronized (lock) {
                        if (run != currentRun) return;
                        skippedIds.add(candidate.id);
                    }
                    skippedArr.put(candidate.id);
                    errors.put(errorItem(candidate, "Video has no BV id"));
                    terminalCount++;
                    emitVideoProgress(run);
                    continue;
                }
                try {
                    List<String> names = fetchTagNames(candidate.bvid, cookie);
                    synchronized (lock) {
                        if (run != currentRun) return;
                        if (names.isEmpty()) {
                            emptyIds.add(candidate.id);
                        } else {
                            okIds.add(candidate.id);
                            tagsBound += names.size();
                        }
                    }
                    if (names.isEmpty()) {
                        emptyArr.put(candidate.id);
                    } else {
                        JSONObject item = new JSONObject();
                        item.put("id", candidate.id);
                        item.put("bvid", candidate.bvid);
                        JSONArray tags = new JSONArray();
                        for (String name : names) tags.put(name);
                        item.put("tags", tags);
                        results.put(item);
                    }
                    terminalCount++;
                } catch (FetchError error) {
                    errors.put(errorItem(candidate, messageOf(error)));
                    Failure policy;
                    synchronized (lock) {
                        policy = classifyFailure(error.status, messageOf(error));
                    }
                    if ("failed".equals(policy.phase)) {
                        // permanent：记 skipped，继续本批下一个
                        synchronized (lock) {
                            if (run != currentRun) return;
                            skippedIds.add(candidate.id);
                        }
                        skippedArr.put(candidate.id);
                        terminalCount++;
                    } else {
                        // risk/transient：中断本批并回退 cursor 到批前值
                        failure = policy;
                        lastProcessedId = cursorBefore;
                        break;
                    }
                }
                emitVideoProgress(run);
                sleepBetweenVideos(run);
            }

            synchronized (lock) {
                if (run != currentRun) return;
                if (terminalCount > 0) cursorAfterVideoId = lastProcessedId;
                int processed = okIds.size() + emptyIds.size() + skippedIds.size();
                int remaining = Math.max(0, total - processed);
                String lastMessage = errors.length() > 0
                        ? errors.getJSONObject(errors.length() - 1).optString("message", "")
                        : "";
                if (run.pauseRequested) {
                    phase = "paused";
                    nextRunAt = 0;
                    if (!lastMessage.isEmpty()) lastError = lastMessage;
                } else if (failure != null) {
                    phase = failure.phase;
                    nextRunAt = failure.nextRunAt;
                    retryAttempt = failure.attempt;
                    riskCount = failure.riskCount;
                    lastError = lastMessage.isEmpty() ? "标签富化失败" : lastMessage;
                } else if (remaining > 0) {
                    phase = "waiting";
                    nextRunAt = System.currentTimeMillis()
                            + run.intervalSeconds * 1000L
                            + random.nextInt(BATCH_DELAY_JITTER_MS + 1);
                    // 插件 6582-6583：有剩余候选的完成批无条件衰减（含仅永久跳过的批）
                    retryAttempt = Math.max(0, retryAttempt - 1);
                    riskCount = Math.max(0, riskCount - 1);
                    lastError = lastMessage;
                } else {
                    phase = "completed";
                    cursorAfterVideoId = 0;
                    nextRunAt = 0;
                    retryAttempt = 0;
                    riskCount = 0;
                    lastError = "";
                }
                if (remaining <= 0) cursorAfterVideoId = 0;
                emitBatchLocked(results, emptyArr, skippedArr, errors);
                emitProgressLocked();
                if ("completed".equals(phase)) return;
            }
        }
    }

    /** 候选：排除本会话已处理集合，优先 id>cursor，不足回绕从头取（插件 6203）。 */
    private List<Candidate> pickBatchLocked(Run run) {
        List<Candidate> remaining = new ArrayList<>();
        for (Candidate candidate : run.candidates) {
            if (okIds.contains(candidate.id) || emptyIds.contains(candidate.id)
                    || skippedIds.contains(candidate.id)) {
                continue;
            }
            remaining.add(candidate);
        }
        List<Candidate> preferred = new ArrayList<>();
        for (Candidate candidate : remaining) {
            if (candidate.id > cursorAfterVideoId) preferred.add(candidate);
        }
        List<Candidate> source = preferred.isEmpty() ? remaining : preferred;
        return new ArrayList<>(source.subList(0, Math.min(run.batchSize, source.size())));
    }

    /** 可被 stop/pause 提前打断的批内节流睡眠。 */
    private void sleepBetweenVideos(Run run) {
        long deadline = System.currentTimeMillis() + VIDEO_GAP_MS
                + random.nextInt(VIDEO_GAP_JITTER_MS);
        while (System.currentTimeMillis() < deadline) {
            if (run.stopRequested || run.pauseRequested) return;
            try {
                Thread.sleep(Math.min(100, Math.max(1, deadline - System.currentTimeMillis())));
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    // ------------------------------------------------------------------
    // 失败策略（shared/favorites-sync-throttle.js 53-95 逐条对应）
    // ------------------------------------------------------------------

    private Failure classifyFailure(int status, String message) {
        String lower = message == null ? "" : message.toLowerCase(Locale.ROOT);
        long now = System.currentTimeMillis();
        int attempt = Math.max(1, retryAttempt + 1);
        if (status == 412 || lower.contains("risk") || lower.contains("风控")) {
            // resolveRiskPausePolicy：15min×2^min(旧riskCount,3)，cap 2h，抖动 0.9–1.1
            long base = Math.min(15L * 60_000L * (1L << Math.min(riskCount, 3)),
                    2L * 60L * 60_000L);
            double jitter = 0.9 + random.nextDouble() * 0.2;
            long delay = Math.min(2L * 60L * 60_000L, Math.round(base * jitter));
            return new Failure("paused", now + delay, attempt, riskCount + 1);
        }
        if (status == 408 || status == 429 || status >= 500
                || lower.contains("timeout") || lower.contains("network")
                || lower.contains("temporar")) {
            // resolveTransientRetryPolicy：2s×2^(attempt-1)，cap 300s，抖动 0.75–1.25
            long exponential = Math.min(2_000L << Math.min(attempt - 1, 20), 300_000L);
            double jitter = 0.75 + random.nextDouble() * 0.5;
            long delay = Math.min(300_000L, Math.round(exponential * jitter));
            return new Failure("waiting", now + delay, attempt, riskCount);
        }
        return new Failure("failed", 0L, attempt, riskCount);
    }

    // ------------------------------------------------------------------
    // 抓取（复用 BiliSync.httpGet；folderVideos 阶段单次尝试，不重试）
    // ------------------------------------------------------------------

    /** 已登录带完整 Cookie；未登录返回 null 匿名尝试。 */
    private String cookieHeader() {
        String sessdata = biliSync.prefs().getString(BiliSync.PREF_SESSDATA, "");
        if (sessdata == null || sessdata.isEmpty()) return null;
        return biliSync.buildCookieHeader();
    }

    private List<String> fetchTagNames(String bvid, String cookie) throws FetchError {
        String url;
        try {
            url = TAGS_API + "?bvid=" + URLEncoder.encode(bvid, "UTF-8");
        } catch (Exception error) {
            throw new FetchError(500, "BV 号编码失败");
        }
        BiliSync.HttpResult result;
        try {
            result = biliSync.httpGet(url, cookie);
        } catch (IOException error) {
            // 插件 toBiliRequestError：网络异常按 500（transient）；timeout 按 504
            String raw = error.getMessage() == null ? "" : error.getMessage();
            if (raw.toLowerCase(Locale.ROOT).contains("timeout")) {
                throw new FetchError(504, "B站接口请求超时");
            }
            throw new FetchError(500, raw.isEmpty() ? "B站接口网络请求失败" : raw);
        }
        if (result.status == 412) {
            throw new FetchError(412, "B站接口请求失败（412）");
        }
        if (result.status != 200) {
            throw new FetchError(result.status, "B站接口请求失败（HTTP " + result.status + "）");
        }
        JSONObject payload;
        try {
            payload = new JSONObject(result.body);
        } catch (Exception error) {
            throw new FetchError(result.status, "B站接口返回了无效 JSON");
        }
        int code = payload.optInt("code", -1);
        if (code != 0) {
            String message = payload.optString("message", "");
            if (message.isEmpty()) message = payload.optString("msg", "");
            if (message.isEmpty()) message = "B站接口返回错误码 " + code;
            throw new FetchError(code == -412 ? 412 : result.status, message);
        }
        // name = tag_name ?? tag_name_v2 ?? name；过滤屏蔽词（小写）；去重保序
        JSONArray data = payload.optJSONArray("data");
        Set<String> seen = new LinkedHashSet<>();
        List<String> names = new ArrayList<>();
        if (data != null) {
            for (int i = 0; i < data.length(); i++) {
                JSONObject item = data.optJSONObject(i);
                if (item == null) continue;
                String raw = firstNonNull(item, "tag_name", "tag_name_v2", "name");
                String name = raw == null ? "" : raw.trim();
                if (name.isEmpty()) continue;
                String key = name.toLowerCase(Locale.ROOT);
                if (BLOCKED_SYSTEM_TAGS.contains(key)) continue;
                if (seen.add(key)) names.add(name);
            }
        }
        return names;
    }

    private static String firstNonNull(JSONObject item, String... keys) {
        for (String key : keys) {
            if (item.has(key) && !item.isNull(key)) return item.optString(key, "");
        }
        return null;
    }

    // ------------------------------------------------------------------
    // 回调与快照（lock 内调用；evalJs 自行切 UI 线程）
    // ------------------------------------------------------------------

    private void emitVideoProgress(Run run) {
        synchronized (lock) {
            if (run != currentRun) return;
            emitProgressLocked();
        }
    }

    private void emitProgressLocked() {
        activity.evalJs("window.bilishelfTagsProgress && window.bilishelfTagsProgress("
                + JSONObject.quote(progressJsonLocked().toString()) + ")");
    }

    private void emitBatchLocked(JSONArray results, JSONArray emptyArr,
                                 JSONArray skippedArr, JSONArray errors) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("results", results);
            payload.put("emptyIds", emptyArr);
            payload.put("skippedIds", skippedArr);
            payload.put("errors", errors);
            payload.put("progress", progressJsonLocked());
            activity.evalJs("window.bilishelfTagsBatch && window.bilishelfTagsBatch("
                    + JSONObject.quote(payload.toString()) + ")");
        } catch (Exception ignored) {
        }
    }

    private JSONObject progressJsonLocked() {
        JSONObject progress = new JSONObject();
        try {
            int processed = okIds.size() + emptyIds.size() + skippedIds.size();
            progress.put("phase", phase);
            progress.put("running", "running".equals(phase) || "waiting".equals(phase));
            progress.put("paused", "paused".equals(phase));
            progress.put("processed", processed);
            progress.put("total", total);
            progress.put("succeeded", okIds.size());
            progress.put("empty", emptyIds.size());
            progress.put("failed", skippedIds.size());
            progress.put("tagsBound", tagsBound);
            progress.put("totalMissing", Math.max(0, total - processed));
            progress.put("nextRunAt", nextRunAt);
            progress.put("retryAttempt", retryAttempt);
            progress.put("riskCount", riskCount);
            progress.put("lastError", lastError);
            progress.put("batchSize", batchSize);
            progress.put("intervalSeconds", intervalSeconds);
        } catch (Exception ignored) {
        }
        return progress;
    }

    private static JSONObject errorItem(Candidate candidate, String message) {
        JSONObject item = new JSONObject();
        try {
            item.put("id", candidate.id);
            item.put("bvid", candidate.bvid);
            item.put("message", message);
        } catch (Exception ignored) {
        }
        return item;
    }

    private static String messageOf(Throwable error) {
        String message = error == null ? null : error.getMessage();
        return message == null || message.isEmpty() ? "标签富化请求失败" : message;
    }
}