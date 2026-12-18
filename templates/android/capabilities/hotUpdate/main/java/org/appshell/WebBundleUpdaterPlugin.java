package org.appshell;

import android.content.Context;
import android.webkit.WebSettings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** 网络和解包在单独队列执行。启动选择、主动回滚及确认都通过同一份状态处理。 */
@CapacitorPlugin(name = "WebBundleUpdater")
public class WebBundleUpdaterPlugin extends Plugin {
    private static final Pattern CHROMIUM_VERSION = Pattern.compile("\\bChrome/(\\d+)\\.");
    private static final ExecutorService DOWNLOADS = Executors.newSingleThreadExecutor();
    private static final long MAX_METADATA_BYTES = 64L * 1024;
    private static final long MAX_DOWNLOAD_BYTES = 100L * 1024 * 1024;
    private static final long MAX_EXTRACTED_BYTES = 150L * 1024 * 1024;
    private static final int MAX_ZIP_ENTRIES = 4096;
    private static final int MAX_REDIRECTS = 3;
    private static volatile WebBundleStore store;

    static void prepareBeforeBridge(Context context) {
        store = new WebBundleStore(context);
    }

    @Override public void load() {
        if (AutoUpdate.NEXT_LAUNCH.equals(AppShellConfig.HOT_UPDATE_APPLY)
            && supportsWebView(WebSettings.getDefaultUserAgent(getContext()))) {
            DOWNLOADS.execute(() -> {
                try { checkLatest(); } catch (Exception ignored) { /* 下次启动重试 */ }
            });
        }
    }

    private String checkLatest() throws Exception {
        String baseline = store.current();
        if (!AutoUpdate.isVersion(baseline)) return "no-baseline";
        AutoUpdate.Latest latest = AutoUpdate.parseLatest(httpGet(AppShellConfig.HOT_UPDATE_LATEST_URL));
        if (latest == null || !AutoUpdate.isNewer(latest.version, baseline)) return "up-to-date";
        if (store.blocked(latest.version)) return "known-bad";
        String reason = AutoUpdate.policy(latest.data, AppShellConfig.SHELL_VERSION, store.bucket);
        if (reason != null) {
            store.withdraw(latest.version);
            return reason;
        }
        if (latest.version.equals(store.pending()) && store.valid(latest.version)) return "already-installed";
        String url = AutoUpdate.resolveUrl(latest.url, AppShellConfig.HOT_UPDATE_LATEST_URL);
        if (url == null) return "bad-url";
        String sha256 = AutoUpdate.parseSha256(httpGet(url + ".sha256"));
        if (sha256 == null) return "no-checksum";
        try {
            stage(url, latest.version, sha256, baseline);
            return "installed";
        } catch (ChecksumMismatch error) { return "checksum-mismatch"; }
        catch (IOException error) { return "rejected"; }
    }

    @PluginMethod public void check(PluginCall call) {
        if (!requireSupportedWebView(call)) return;
        DOWNLOADS.execute(() -> {
            try { call.resolve(new JSObject().put("status", checkLatest())); }
            catch (Exception e) { call.reject("检查热更新失败", "UPDATE_FAILED", e); }
        });
    }

    @PluginMethod public void getInfo(PluginCall call) {
        call.resolve(new JSObject().put("shellVersion", AppShellConfig.SHELL_VERSION)
            .put("bundleVersion", store.active()).put("apply", AppShellConfig.HOT_UPDATE_APPLY)
            .put("bakedVersion", EmbeddedWebBundleState.embeddedWebVersion(getContext())).put("webVersion", store.current()));
    }

    @PluginMethod public void pending(PluginCall call) {
        String version = store.pending();
        call.resolve(new JSObject().put("pending", version == null ? JSONObject.NULL : new JSObject().put("version", version)));
    }

    @PluginMethod public void history(PluginCall call) { call.resolve(store.history()); }

    @PluginMethod public void notifyReady(PluginCall call) {
        if (!requireSupportedWebView(call)) return;
        store.confirm();
        call.resolve();
    }

    private static final class ChecksumMismatch extends IOException {}

    private File stage(String url, String version, String sha, String baseline) throws Exception {
        if (!store.accepts(version)) throw new IOException("不可安装的版本");
        if (!store.valid(version)) {
            File zip = new File(getContext().getCacheDir(), "webbundle-" + version + ".zip");
            try {
                download(url, zip, sha);
                extract(zip, version);
            } finally {
                zip.delete();
                EmbeddedWebBundleState.deleteRecursively(store.directory(version + ".tmp"));
            }
        }
        if (!store.stage(version, baseline)) throw new IOException("更新目标不可用");
        return store.directory(version);
    }

    static boolean allowedInstallUrl(String rawUrl, String latestUrl) {
        if (rawUrl == null || latestUrl == null || latestUrl.isEmpty()) return false;
        try {
            URI target = URI.create(rawUrl);
            URI configured = URI.create(latestUrl);
            if (!"https".equalsIgnoreCase(target.getScheme()) || !"https".equalsIgnoreCase(configured.getScheme())) return false;
            if (target.getRawUserInfo() != null || configured.getRawUserInfo() != null) return false;
            String targetHost = target.getHost();
            String configuredHost = configured.getHost();
            if (targetHost == null || configuredHost == null || !targetHost.equalsIgnoreCase(configuredHost)) return false;
            int targetPort = target.getPort() == -1 ? 443 : target.getPort();
            int configuredPort = configured.getPort() == -1 ? 443 : configured.getPort();
            return targetPort == configuredPort;
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    @PluginMethod public void install(PluginCall call) {
        if (!requireSupportedWebView(call)) return;
        String url = call.getString("url");
        String version = call.getString("version");
        String sha = AutoUpdate.parseSha256(call.getString("sha256"));
        if (!allowedInstallUrl(url, AppShellConfig.HOT_UPDATE_LATEST_URL) || !AutoUpdate.isVersion(version) || sha == null) {
            call.reject("需要同源 https 的 url、三段版本号和 sha256", "INVALID_ARGUMENT");
            return;
        }
        DOWNLOADS.execute(() -> {
            try {
                File dir = stage(url, version, sha, store.current());
                call.resolve(new JSObject().put("path", dir.getAbsolutePath()));
            } catch (Exception error) { call.reject("热更新包安装失败", "UPDATE_FAILED", error); }
        });
    }

    @PluginMethod public void activate(PluginCall call) {
        if (!requireSupportedWebView(call)) return;
        String version = call.getString("version", store.pending());
        String path = call.getString("path");
        if (!AutoUpdate.isVersion(version) || (path != null && !store.directory(version).getAbsolutePath().equals(path))
            || !store.activate(version)) {
            call.reject("没有可用的待启用版本", "UPDATE_REJECTED");
            return;
        }
        switchPage(call);
    }

    @PluginMethod public void rollback(PluginCall call) {
        if (!store.rollback(call.getString("version"))) {
            call.reject("回滚目标不可用", "UPDATE_REJECTED");
            return;
        }
        switchPage(call);
    }

    private void switchPage(PluginCall call) {
        String active = store.active();
        call.resolve(new JSObject().put("version", store.current()));
        android.app.Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (getBridge() == null) return;
            if (active == null) getBridge().setServerAssetPath("public");
            else getBridge().setServerBasePath(store.directory(active).getAbsolutePath());
        });
    }

    private static HttpURLConnection openHttpsConnection(String rawUrl, int connectTimeoutMs, int readTimeoutMs) throws IOException {
        URI current;
        try {
            current = URI.create(rawUrl);
        } catch (IllegalArgumentException error) {
            throw new IOException("无效地址", error);
        }
        for (int hops = 0; hops <= MAX_REDIRECTS; hops++) {
            if (!"https".equalsIgnoreCase(current.getScheme()) || current.getRawUserInfo() != null) {
                throw new IOException("仅允许无凭证的 https 地址");
            }
            HttpURLConnection connection = (HttpURLConnection) current.toURL().openConnection();
            connection.setConnectTimeout(connectTimeoutMs);
            connection.setReadTimeout(readTimeoutMs);
            connection.setInstanceFollowRedirects(false);
            int code = connection.getResponseCode();
            if (code >= 300 && code < 400) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || location.isEmpty() || hops == MAX_REDIRECTS) {
                    throw new IOException("重定向无效或次数过多: HTTP " + code);
                }
                try {
                    current = current.resolve(location);
                } catch (IllegalArgumentException error) {
                    throw new IOException("重定向地址无效", error);
                }
                continue;
            }
            if (code != 200) {
                connection.disconnect();
                throw new IOException("HTTP " + code);
            }
            return connection;
        }
        throw new IOException("重定向次数过多");
    }

    private static String httpGet(String url) throws IOException {
        HttpURLConnection connection = openHttpsConnection(url, 15_000, 30_000);
        try {
            long contentLength = connection.getContentLengthLong();
            if (contentLength > MAX_METADATA_BYTES) {
                throw new IOException("元数据响应超过大小限制");
            }
            try (InputStream in = connection.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                copy(in, out, MAX_METADATA_BYTES);
                return out.toString("UTF-8");
            }
        } finally {
            connection.disconnect();
        }
    }

    // 华为等厂商的 WebView 包版本不等于 Chromium 版本；以实际渲染内核为准。
    static boolean supportsWebView(String userAgent) {
        if (userAgent == null) return false;
        Matcher match = CHROMIUM_VERSION.matcher(userAgent);
        if (!match.find()) return false;
        try {
            return Integer.parseInt(match.group(1)) >= 111;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    private boolean requireSupportedWebView(PluginCall call) {
        if (supportsWebView(WebSettings.getDefaultUserAgent(getContext()))) return true;
        call.reject("请先更新 Android System WebView 或 Chrome 后重试", "UNSUPPORTED_WEBVIEW");
        return false;
    }

    // ── 下载与解压 ──────────────────────────────────────────────────────────

    private void download(String url, File target, String expectedSha256) throws Exception {
        HttpURLConnection connection = openHttpsConnection(url, 15_000, 60_000);
        try {
            long contentLength = connection.getContentLengthLong();
            if (contentLength > MAX_DOWNLOAD_BYTES) {
                throw new IOException("热更新包超过大小限制");
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = new DigestInputStream(
                    new BufferedInputStream(connection.getInputStream()), digest);
                 OutputStream out = new FileOutputStream(target)) {
                copy(in, out, MAX_DOWNLOAD_BYTES);
            }
            String actual = hex(digest.digest());
            if (!actual.equalsIgnoreCase(expectedSha256.trim())) {
                throw new ChecksumMismatch();
            }
        } finally {
            connection.disconnect();
        }
    }

    private File extract(File zip, String version) throws IOException {
        File root = new File(getContext().getFilesDir(), EmbeddedWebBundleState.BUNDLES_DIR);
        File finalDir = new File(root, version);
        File tmpDir = new File(root, version + ".tmp");
        EmbeddedWebBundleState.deleteRecursively(tmpDir);
        if (!tmpDir.mkdirs() && !tmpDir.isDirectory()) {
            throw new IOException("建不了解压目录 " + tmpDir);
        }
        String tmpCanonical = tmpDir.getCanonicalPath() + File.separator;
        int entries = 0;
        long totalBytes = 0;
        try (ZipInputStream in = new ZipInputStream(new BufferedInputStream(new FileInputStream(zip)))) {
            ZipEntry entry;
            while ((entry = in.getNextEntry()) != null) {
                if (++entries > MAX_ZIP_ENTRIES) {
                    throw new IOException("zip 条目数量超过限制");
                }
                File out = new File(tmpDir, entry.getName());
                // zip-slip：条目名里的 ../ 会把文件写出目录外
                if (!out.getCanonicalPath().startsWith(tmpCanonical)) {
                    throw new IOException("非法 zip 条目 " + entry.getName());
                }
                if (entry.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    out.mkdirs();
                    continue;
                }
                //noinspection ResultOfMethodCallIgnored
                out.getParentFile().mkdirs();
                try (OutputStream fileOut = new FileOutputStream(out)) {
                    totalBytes += copy(in, fileOut, MAX_EXTRACTED_BYTES - totalBytes);
                }
            }
        }
        if (!new File(tmpDir, "index.html").isFile()) {
            EmbeddedWebBundleState.deleteRecursively(tmpDir);
            throw new IOException("包里没有 index.html，不是前端产物");
        }
        WebBundleContract.validatePublishedBundle(tmpDir, version);
        EmbeddedWebBundleState.deleteRecursively(finalDir);
        if (!tmpDir.renameTo(finalDir)) {
            EmbeddedWebBundleState.deleteRecursively(tmpDir);
            throw new IOException("改名失败 " + tmpDir + " → " + finalDir);
        }
        return finalDir;
    }

    /** 带上限的流拷贝，超过 maxBytes 立刻中止，防止内存或存储耗尽。 */
    private static long copy(InputStream in, OutputStream out, long maxBytes) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long total = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) {
                throw new IOException("数据体积超过限制");
            }
            out.write(buffer, 0, read);
        }
        return total;
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

}
