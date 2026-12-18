package org.appshell.kit.downloads;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.PersistableBundle;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

// 每次重新入队使用新的 jobId。暂停或取消后的旧网络回调不得再改写文件。
final class DownloadStore {
    private static final String UUID_PATTERN = "[a-f0-9-]{36}";
    private static final ConcurrentHashMap<String, AtomicBoolean> tokens = new ConcurrentHashMap<>();

    static AtomicBoolean registerToken(String id) {
        AtomicBoolean token = new AtomicBoolean(false);
        AtomicBoolean previous = tokens.put(id, token);
        if (previous != null) previous.set(true);
        return token;
    }

    static void invalidate(String id) {
        if (id == null) return;
        AtomicBoolean previous = tokens.remove(id);
        if (previous != null) previous.set(true);
    }

    static void releaseToken(String id, AtomicBoolean token) {
        if (id != null && token != null) tokens.remove(id, token);
    }

    private static File recordsDir(Context ctx) throws IOException {
        File dir = new File(ctx.getNoBackupFilesDir(), "appshell-downloads");
        if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException();
        return dir;
    }

    private static File recordFile(Context ctx, String id) throws IOException {
        if (id == null || !id.matches(UUID_PATTERN)) throw new IllegalArgumentException("NOT_FOUND");
        return new File(recordsDir(ctx), id + ".json");
    }

    private static List<String> allIds(Context ctx) throws IOException {
        File[] files = recordsDir(ctx).listFiles();
        List<String> ids = new ArrayList<>();
        if (files == null) return ids;
        for (File f : files) {
            String name = f.getName();
            if (f.isFile() && name.endsWith(".json")) {
                String id = name.substring(0, name.length() - 5);
                if (id.matches(UUID_PATTERN)) ids.add(id);
            }
        }
        return ids;
    }

    static File part(Context ctx, JSObject row) {
        return new File(ctx.getFilesDir(), ".appshell-" + row.optString("id") + ".part");
    }

    static File target(Context ctx, String name) {
        return new File(new File(ctx.getFilesDir(), "appshell-files"), name);
    }

    static synchronized void save(Context ctx, JSObject row) throws IOException {
        AtomicFile atomic = new AtomicFile(recordFile(ctx, row.optString("id")));
        FileOutputStream out = atomic.startWrite();
        try {
            out.write(row.toString().getBytes(StandardCharsets.UTF_8));
            atomic.finishWrite(out);
        } catch (IOException | RuntimeException e) {
            atomic.failWrite(out);
            throw e instanceof IOException ? (IOException) e : new IOException(e);
        }
    }

    static JSObject get(Context ctx, String id) throws Exception {
        File file = recordFile(ctx, id);
        if (!file.exists() && !new File(file.getPath() + ".bak").exists()) {
            throw new IllegalArgumentException("NOT_FOUND");
        }
        byte[] bytes = new AtomicFile(file).readFully();
        return new JSObject(new String(bytes, StandardCharsets.UTF_8));
    }

    static boolean active(JSObject row) {
        return "queued".equals(row.optString("state")) || "running".equals(row.optString("state"));
    }

    private static JSObject view(Context ctx, JSObject row) {
        String state = row.optString("state");
        long received = state.equals("completed") ? row.optLong("total") : part(ctx, row).length();
        return new JSObject().put("id", row.optString("id")).put("name", row.optString("name"))
            .put("received", received).put("total", row.opt("total") == null ? JSONObject.NULL : row.opt("total"))
            .put("state", state).put("error", row.opt("error") == null ? JSONObject.NULL : row.opt("error"));
    }

    private static void schedule(Context ctx, JSObject row) throws IOException {
        invalidate(row.optString("id"));
        JobScheduler scheduler = ctx.getSystemService(JobScheduler.class);
        if (scheduler == null) {
            row.put("state", "failed").put("error", "SCHEDULING_FAILED");
            save(ctx, row);
            return;
        }
        int number;
        do { number = UUID.randomUUID().hashCode() & 0x7fffffff; } while (scheduler.getPendingJob(number) != null);
        PersistableBundle extras = new PersistableBundle();
        extras.putString("id", row.optString("id"));
        JobInfo job = new JobInfo.Builder(number, new ComponentName(ctx, DownloadService.class))
            .setExtras(extras).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(30000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).build();
        row.put("jobId", number).put("state", "queued");
        row.remove("error");
        save(ctx, row);
        if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) {
            row.put("state", "failed").put("error", "SCHEDULING_FAILED");
            save(ctx, row);
        }
    }

    static synchronized void restore(Context ctx) {
        JobScheduler scheduler = ctx.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        List<String> ids;
        try { ids = allIds(ctx); } catch (IOException ignored) { return; }
        for (String id : ids) {
            try {
                JSObject row = get(ctx, id);
                if (active(row) && scheduler.getPendingJob(row.optInt("jobId")) == null) schedule(ctx, row);
            } catch (Exception ignored) { /* 其他任务仍可恢复 */ }
        }
    }

    static synchronized JSObject perform(Context ctx, String action, JSObject data) throws Exception {
        if ("list".equals(action)) {
            JSONArray tasks = new JSONArray();
            for (String id : allIds(ctx)) {
                try { tasks.put(view(ctx, get(ctx, id))); } catch (Exception ignored) {}
            }
            return new JSObject().put("tasks", tasks);
        }
        if ("enqueue".equals(action)) {
            String name = data.optString("name");
            URI uri;
            try { uri = URI.create(data.optString("url")); }
            catch (IllegalArgumentException e) { throw new IllegalArgumentException("INVALID_ARGUMENT"); }
            if (!name.matches("[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}") || name.endsWith(".")
                || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) {
                throw new IllegalArgumentException("INVALID_ARGUMENT");
            }
            if (target(ctx, name).exists()) throw new IllegalArgumentException("ALREADY_EXISTS");
            for (String id : allIds(ctx)) {
                try {
                    JSObject row = get(ctx, id);
                    if (name.equals(row.optString("name")) && !row.optString("state").matches("completed|cancelled")) {
                        throw new IllegalArgumentException("ALREADY_EXISTS");
                    }
                } catch (IllegalArgumentException e) {
                    if ("ALREADY_EXISTS".equals(e.getMessage())) throw e;
                } catch (Exception ignored) {}
            }
            JSObject row = new JSObject().put("id", UUID.randomUUID().toString()).put("name", name).put("url", uri.toString());
            schedule(ctx, row);
            return view(ctx, row);
        }
        JSObject row = get(ctx, data.optString("id"));
        String state = row.optString("state");
        switch (action) {
            case "get": break;
            case "pause":
            case "cancel":
                boolean pause = "pause".equals(action);
                if (pause ? !active(row) : state.matches("completed|cancelled")) throw new IllegalArgumentException("INVALID_STATE");
                invalidate(row.optString("id"));
                if (active(row)) {
                    JobScheduler scheduler = ctx.getSystemService(JobScheduler.class);
                    if (scheduler != null) scheduler.cancel(row.optInt("jobId"));
                }
                row.put("state", pause ? "paused" : "cancelled");
                if (!pause) {
                    part(ctx, row).delete();
                    row.remove("url");
                    row.remove("error");
                }
                save(ctx, row);
                break;
            case "resume":
                if (!state.matches("paused|failed")) throw new IllegalArgumentException("INVALID_STATE");
                row.put("failures", 0);
                schedule(ctx, row);
                break;
            case "remove":
                if (!state.matches("failed|completed|cancelled")) throw new IllegalArgumentException("INVALID_STATE");
                invalidate(row.optString("id"));
                part(ctx, row).delete();
                new AtomicFile(recordFile(ctx, row.optString("id"))).delete();
                return new JSObject();
            default: throw new IllegalArgumentException("INVALID_ARGUMENT");
        }
        return view(ctx, row);
    }
}
