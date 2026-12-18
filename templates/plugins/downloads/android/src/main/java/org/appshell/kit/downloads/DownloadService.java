package org.appshell.kit.downloads;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

public final class DownloadService extends JobService {
    private static final long MAX_BYTES = 512L * 1024 * 1024;
    private final Map<Integer, Transfer> running = new HashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override public boolean onStartJob(JobParameters params) {
        Transfer task = new Transfer(params);
        running.put(params.getJobId(), task);
        new Thread(task, "appshell-download").start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Transfer task = running.remove(params.getJobId());
        if (task == null) return false;
        synchronized (DownloadStore.class) {
            task.stopped = true;
            AtomicBoolean token = task.cancelled;
            if (token != null) token.set(true);
        }
        HttpURLConnection connection = task.connection;
        if (connection != null) new Thread(connection::disconnect).start();
        return true;
    }

    private static void publishFile(File temp, File target) throws IOException {
        try {
            android.system.Os.link(temp.getPath(), target.getPath());
            temp.delete();
            return;
        } catch (android.system.ErrnoException e) {
            if (e.errno == android.system.OsConstants.EEXIST) {
                throw new IllegalStateException("ALREADY_EXISTS");
            }
            if (e.errno != android.system.OsConstants.EPERM
                && e.errno != android.system.OsConstants.EXDEV
                && e.errno != android.system.OsConstants.ENOTSUP
                && e.errno != android.system.OsConstants.EOPNOTSUPP
                && e.errno != android.system.OsConstants.EACCES) {
                throw new IOException("Link failed", e);
            }
        }
        if (target.exists()) throw new IllegalStateException("ALREADY_EXISTS");
        if (temp.renameTo(target)) return;
        File copy = File.createTempFile(".publish-", ".tmp", target.getParentFile());
        try {
            try (InputStream in = new FileInputStream(temp); FileOutputStream out = new FileOutputStream(copy)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) != -1; ) out.write(buf, 0, n);
                out.getFD().sync();
            }
            if (target.exists()) throw new IllegalStateException("ALREADY_EXISTS");
            if (!copy.renameTo(target)) throw new IOException("Rename failed");
        } finally {
            copy.delete();
        }
        temp.delete();
    }

    private final class Transfer implements Runnable {
        final JobParameters params;
        final String id;
        volatile HttpURLConnection connection;
        volatile boolean stopped;
        volatile AtomicBoolean cancelled;

        Transfer(JobParameters params) {
            this.params = params;
            id = params.getExtras().getString("id");
        }

        boolean valid() {
            if (stopped) return false;
            try {
                JSObject saved = DownloadStore.get(DownloadService.this, id);
                return saved.optInt("jobId") == params.getJobId() && DownloadStore.active(saved);
            } catch (Exception error) { return false; }
        }

        @Override public void run() {
            boolean retry = false;
            try { receive(); }
            catch (Exception failure) {
                synchronized (DownloadStore.class) {
                    try {
                        if (valid()) {
                            JSObject row = DownloadStore.get(DownloadService.this, id);
                            int failures = row.optInt("failures") + 1;
                            retry = failure instanceof IOException && failures < 4;
                            String reason = failure instanceof IllegalArgumentException ? "INVALID_RANGE"
                                : failure instanceof IllegalStateException ? failure.getMessage() : "DOWNLOAD_ERROR";
                            row.put("failures", failures).put("state", retry ? "queued" : "failed").put("error", reason);
                            DownloadStore.save(DownloadService.this, row);
                        }
                    } catch (Exception ignored) { retry = true; }
                }
            } finally {
                DownloadStore.releaseToken(id, cancelled);
                if (connection != null) connection.disconnect();
                boolean reschedule = retry;
                main.post(() -> {
                    if (running.remove(params.getJobId(), this)) jobFinished(params, reschedule);
                });
            }
        }

        private void receive() throws Exception {
            JSObject row;
            File temp;
            long offset;
            String validator;
            AtomicBoolean token;
            synchronized (DownloadStore.class) {
                if (!valid()) return;
                token = DownloadStore.registerToken(id);
                cancelled = token;
                row = DownloadStore.get(DownloadService.this, id);
                temp = DownloadStore.part(DownloadService.this, row);
                validator = row.optString("validator");
                offset = validator.isEmpty() ? 0 : temp.length();
                row.put("state", "running");
                row.remove("error");
                DownloadStore.save(DownloadService.this, row);
            }
            connection = (HttpURLConnection) new URL(row.optString("url")).openConnection();
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (offset > 0) {
                connection.setRequestProperty("Range", "bytes=" + offset + "-");
                connection.setRequestProperty("If-Range", validator);
            }
            int status = connection.getResponseCode();
            if (status != 200 && status != 206) throw new IllegalStateException("HTTP_ERROR");
            String encoding = connection.getContentEncoding();
            if (encoding != null && !"identity".equalsIgnoreCase(encoding)) throw new IllegalStateException("HTTP_ERROR");
            String tag = connection.getHeaderField("ETag");
            if (tag == null || tag.startsWith("W/")) tag = connection.getHeaderField("Last-Modified");
            long contentLength = connection.getContentLengthLong();
            long total = RangePolicy.total(status, connection.getHeaderField("Content-Range"), offset, contentLength);
            boolean append = status == 206;
            if (append && ((tag != null && !tag.equals(validator)) || (row.has("total") && total != row.optLong("total")))) {
                throw new IllegalArgumentException();
            }
            if (total > MAX_BYTES || contentLength > MAX_BYTES || (append && offset > MAX_BYTES)) {
                throw new IllegalStateException("TOO_LARGE");
            }
            try (InputStream input = connection.getInputStream()) {
                FileOutputStream stream;
                synchronized (DownloadStore.class) {
                    if (!valid() || token.get()) return;
                    stream = new FileOutputStream(temp, append);
                }
                try (FileOutputStream output = stream) {
                    synchronized (DownloadStore.class) {
                        if (!valid() || token.get()) return;
                        if (total >= 0) row.put("total", total); else row.remove("total");
                        if (!append) row.put("validator", tag == null ? "" : tag);
                        DownloadStore.save(DownloadService.this, row);
                    }
                    long written = append ? offset : 0;
                    byte[] buffer = new byte[65536];
                    for (int count; (count = input.read(buffer)) != -1;) {
                        if (stopped || token.get()) return;
                        written += count;
                        if (written > MAX_BYTES) throw new IllegalStateException("TOO_LARGE");
                        output.write(buffer, 0, count);
                    }
                    if (stopped || token.get()) return;
                    output.getFD().sync();
                }
            }
            synchronized (DownloadStore.class) {
                if (!valid() || token.get()) return;
                if (temp.length() > MAX_BYTES) throw new IllegalStateException("TOO_LARGE");
                if (total >= 0 && temp.length() != total) throw new IOException("incomplete");
                File target = DownloadStore.target(DownloadService.this, row.optString("name"));
                File parent = target.getParentFile();
                if (parent != null && !parent.mkdirs() && !parent.isDirectory()) throw new IOException();
                publishFile(temp, target);
                row.put("total", target.length()).put("state", "completed");
                row.remove("url");
                DownloadStore.save(DownloadService.this, row);
            }
        }
    }
}
