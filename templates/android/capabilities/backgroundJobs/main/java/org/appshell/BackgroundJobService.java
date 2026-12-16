package org.appshell;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.util.HashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

public final class BackgroundJobService extends JobService {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final HashMap<JobParameters, Future<?>> running = new HashMap<>();

    private JSONObject current(JobParameters params) throws Exception {
        SharedPreferences prefs = BackgroundJobsPlugin.store(this);
        String id = params.getExtras().getString("id");
        JSONObject job = new JSONObject(prefs.getString(id, "{}"));
        if (!"scheduled".equals(job.optString("state")) ||
            !job.optString("token").equals(params.getExtras().getString("token"))) return null;
        return job;
    }

    private static JSONObject fetch(String url) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(url).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            if (connection.getResponseCode() != 200) throw new IllegalStateException();
            try (InputStream input = connection.getInputStream()) {
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] bytes = new byte[4096];
                int count;
                while ((count = input.read(bytes)) != -1) {
                    if (Thread.currentThread().isInterrupted() || output.size() + count > 32768) throw new IllegalStateException();
                    output.write(bytes, 0, count);
                }
                return new JSONObject(output.toString("UTF-8"));
            }
        } finally { connection.disconnect(); }
    }

    @Override public boolean onStartJob(JobParameters params) {
        running.put(params, pool.submit(() -> {
            JSONObject data = null;
            boolean success = false;
            try {
                JSONObject job = current(params);
                if (job != null && !job.isNull("source")) {
                    String url = BackgroundJobsPlugin.source(job.getString("source"));
                    if (!url.equals(job.getString("url"))) throw new IllegalStateException();
                    data = fetch(url);
                }
                success = true;
            } catch (Exception ignored) { }
            JSONObject result = data;
            boolean ok = success;
            main.post(() -> finish(params, ok, result));
        }));
        return true;
    }

    private void finish(JobParameters params, boolean ok, JSONObject data) {
        if (running.remove(params) == null) return;
        boolean retry = false;
        synchronized (BackgroundJobsPlugin.class) {
            try {
                JSONObject job = current(params);
                if (job != null) {
                    job.put("state", ok ? "completed" : "failed");
                    if (ok && data != null) job.put("data", data);
                    retry = !BackgroundJobsPlugin.store(this).edit().putString(job.getString("id"), job.toString()).commit();
                }
            } catch (Exception ignored) { }
        }
        jobFinished(params, retry);
    }

    @Override public boolean onStopJob(JobParameters params) {
        Future<?> task = running.remove(params);
        if (task != null) task.cancel(true);
        return true;
    }

    @Override public void onDestroy() {
        pool.shutdownNow();
        super.onDestroy();
    }
}
