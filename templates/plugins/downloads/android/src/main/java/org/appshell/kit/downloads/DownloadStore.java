package org.appshell.kit.downloads;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.PersistableBundle;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

// 每次重新入队使用新的 jobId。暂停或取消后的旧网络回调不得再改写文件。
final class DownloadStore {
    private static SharedPreferences records(Context ctx) {
        return ctx.getSharedPreferences("appshell-downloads", Context.MODE_PRIVATE);
    }

    static File part(Context ctx, JSObject row) {
        return new File(ctx.getFilesDir(), ".appshell-" + row.optString("id") + ".part");
    }

    static File target(Context ctx, String name) {
        return new File(new File(ctx.getFilesDir(), "appshell-files"), name);
    }

    static synchronized void save(Context ctx, JSObject row) throws IOException {
        if (!records(ctx).edit().putString(row.optString("id"), row.toString()).commit()) throw new IOException();
    }

    static JSObject get(Context ctx, String id) throws Exception {
        String data = records(ctx).getString(id, null);
        if (data == null) throw new IllegalArgumentException("NOT_FOUND");
        return new JSObject(data);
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
        JobScheduler scheduler = ctx.getSystemService(JobScheduler.class);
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
        for (String id : records(ctx).getAll().keySet()) {
            try {
                JSObject row = get(ctx, id);
                if (active(row) && scheduler.getPendingJob(row.optInt("jobId")) == null) schedule(ctx, row);
            } catch (Exception ignored) { /* 其他任务仍可恢复 */ }
        }
    }

    static synchronized JSObject perform(Context ctx, String action, JSObject data) throws Exception {
        if ("list".equals(action)) {
            JSONArray tasks = new JSONArray();
            for (String id : records(ctx).getAll().keySet()) tasks.put(view(ctx, get(ctx, id)));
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
            for (String id : records(ctx).getAll().keySet()) {
                JSObject row = get(ctx, id);
                if (name.equals(row.optString("name")) && !row.optString("state").matches("completed|cancelled")) {
                    throw new IllegalArgumentException("ALREADY_EXISTS");
                }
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
                if (active(row)) ctx.getSystemService(JobScheduler.class).cancel(row.optInt("jobId"));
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
                schedule(ctx, row);
                break;
            case "remove":
                if (!state.matches("failed|completed|cancelled")) throw new IllegalArgumentException("INVALID_STATE");
                part(ctx, row).delete();
                records(ctx).edit().remove(row.optString("id")).commit();
                return new JSObject();
            default: throw new IllegalArgumentException("INVALID_ARGUMENT");
        }
        return view(ctx, row);
    }
}
