package org.appshell;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.PersistableBundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "BackgroundJobs")
public final class BackgroundJobsPlugin extends Plugin {
    private static final int BASE = 0x41530000;
    static SharedPreferences store(Context context) {
        return context.getSharedPreferences("appshell-jobs-" + AppShellConfig.ENVIRONMENT, Context.MODE_PRIVATE);
    }

    static String source(String name) throws Exception {
        return new JSONObject(AppShellConfig.RUNTIME_INFO).getJSONObject("backgroundJobs").getString(name);
    }

    static JSObject snapshot(JSONObject job) throws Exception {
        JSObject result = new JSObject();
        for (String key : new String[] { "id", "source", "dueAt", "state", "data" }) result.put(key, job.get(key));
        return result;
    }

    static JobInfo build(Context context, JSONObject job) throws Exception {
        PersistableBundle args = new PersistableBundle();
        args.putString("id", job.getString("id"));
        args.putString("token", job.getString("token"));
        JobInfo.Builder builder = new JobInfo.Builder(job.getInt("slot"), new ComponentName(context, BackgroundJobService.class))
                .setMinimumLatency(Math.max(0L, job.getLong("dueAt") - System.currentTimeMillis()))
                .setPersisted(true).setExtras(args);
        if (!job.isNull("source")) builder.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
        return builder.build();
    }

    @Override public void load() {
        synchronized (BackgroundJobsPlugin.class) {
            JobScheduler scheduler = getContext().getSystemService(JobScheduler.class);
            for (Object raw : store(getContext()).getAll().values()) {
                try {
                    JSONObject job = new JSONObject((String) raw);
                    if (!"scheduled".equals(job.getString("state"))) continue;
                    JobInfo pending = scheduler.getPendingJob(job.getInt("slot"));
                    if (pending == null || !job.getString("token").equals(pending.getExtras().getString("token"))) {
                        scheduler.schedule(build(getContext(), job));
                    }
                } catch (Exception ignored) { }
            }
        }
    }

    @PluginMethod public void schedule(PluginCall call) { perform(call, "schedule"); }
    @PluginMethod public void get(PluginCall call) { perform(call, "get"); }
    @PluginMethod public void list(PluginCall call) { perform(call, "list"); }
    @PluginMethod public void cancel(PluginCall call) { perform(call, "cancel"); }
    @PluginMethod public void remove(PluginCall call) { perform(call, "remove"); }

    private void perform(PluginCall call, String action) {
        synchronized (BackgroundJobsPlugin.class) {
            try {
                SharedPreferences prefs = store(getContext());
                JobScheduler scheduler = getContext().getSystemService(JobScheduler.class);
                if (action.equals("list")) {
                    JSONArray jobs = new JSONArray();
                    for (Object raw : prefs.getAll().values()) jobs.put(snapshot(new JSONObject((String) raw)));
                    call.resolve(new JSObject().put("jobs", jobs));
                    return;
                }
                String id = call.getString("id", "");
                if (!id.matches("[a-zA-Z0-9_-]{1,64}")) { call.reject("任务 ID 无效", "INVALID_ARGUMENT"); return; }
                if (action.equals("schedule")) {
                    String name = call.getString("source");
                    Double delay = call.getDouble("delayMs");
                    if (delay == null || delay < 1000 || delay > 604800000 || delay != Math.floor(delay) ||
                            (call.getData().has("source") && !call.getData().isNull("source") && name == null)) {
                        call.reject("参数无效", "INVALID_ARGUMENT"); return;
                    }
                    String url;
                    try { url = name == null ? null : source(name); }
                    catch (Exception e) { call.reject("数据源未登记", "INVALID_ARGUMENT"); return; }
                    boolean[] used = new boolean[16];
                    for (Object raw : prefs.getAll().values()) used[new JSONObject((String) raw).getInt("slot") - BASE] = true;
                    int slot = 0;
                    while (slot < used.length && used[slot]) slot++;
                    if (slot == used.length || prefs.contains(id)) { call.reject("任务已存在或队列已满", "BUSY"); return; }
                    JSONObject job = new JSONObject().put("id", id).put("token", UUID.randomUUID().toString())
                        .put("slot", BASE + slot).put("state", "scheduled").put("data", JSONObject.NULL)
                        .put("dueAt", System.currentTimeMillis() + delay.longValue())
                        .put("source", name == null ? JSONObject.NULL : name).put("url", url == null ? JSONObject.NULL : url);
                    JobInfo info = build(getContext(), job);
                    if (!prefs.edit().putString(id, job.toString()).commit()) throw new IllegalStateException();
                    try {
                        if (scheduler.schedule(info) != JobScheduler.RESULT_SUCCESS) throw new IllegalStateException();
                    } catch (Exception error) {
                        prefs.edit().remove(id).commit();
                        call.reject("系统调度不可用", "UNAVAILABLE"); return;
                    }
                    call.resolve(snapshot(job));
                    return;
                }
                if (!prefs.contains(id)) { call.reject("找不到任务", "NOT_FOUND"); return; }
                JSONObject job = new JSONObject(prefs.getString(id, ""));
                boolean scheduled = job.getString("state").equals("scheduled");
                if (action.equals("cancel") && scheduled) {
                    job.put("state", "cancelled");
                    if (!prefs.edit().putString(id, job.toString()).commit()) throw new IllegalStateException();
                    scheduler.cancel(job.getInt("slot"));
                }
                if (action.equals("remove")) {
                    if (scheduled) { call.reject("请先取消任务", "BUSY"); return; }
                    if (!prefs.edit().remove(id).commit()) throw new IllegalStateException();
                    call.resolve();
                } else call.resolve(snapshot(job));
            } catch (Exception e) { call.reject("后台任务存储失败", "STORAGE_ERROR"); }
        }
    }
}
