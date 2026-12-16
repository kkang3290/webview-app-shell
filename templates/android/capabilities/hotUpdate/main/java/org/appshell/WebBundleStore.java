package org.appshell;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import com.getcapacitor.plugin.WebView;
import java.io.File;
import java.io.IOException;
import java.security.SecureRandom;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** 本地只以版本号定位目录。保留已有偏好键，让升级前装好的包仍需经过同一份清单校验。 */
final class WebBundleStore {
    private final SharedPreferences prefs;
    private final SharedPreferences cap;
    private final File root;
    private final BundleState state;
    final int bucket;

    WebBundleStore(Context context) {
        prefs = context.getSharedPreferences(EmbeddedWebBundleState.OWN_PREFS, Context.MODE_PRIVATE);
        cap = context.getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
        root = new File(context.getFilesDir(), EmbeddedWebBundleState.BUNDLES_DIR);
        SharedPreferences install = context.getSharedPreferences("appshell-rollout", Context.MODE_PRIVATE);
        int saved = install.getInt("bucket", -1);
        bucket = saved >= 0 && saved < 100 ? saved : new SecureRandom().nextInt(100);
        if (saved != bucket) install.edit().putInt("bucket", bucket).apply();
        state = new BundleState(EmbeddedWebBundleState.embeddedWebVersion(context));
        state.active = readVersion("version");
        state.pending = readVersion("pendingVersion");
        state.confirmed = state.active == null || prefs.getBoolean("confirmed", false);
        state.attempts = prefs.getInt("attempts", 0);
        readVersions("history", state.history);
        readVersions("badVersions", state.blocked);
        state.prepare(AutoUpdate.NEXT_LAUNCH.equals(AppShellConfig.HOT_UPDATE_APPLY), this::valid);
        save();
        prune();
    }

    private String readVersion(String key) {
        String value = prefs.getString(key, null);
        return AutoUpdate.isVersion(value) ? value : null;
    }

    private void readVersions(String key, List<String> result) {
        for (String version : prefs.getString(key, "").split(",")) {
            if (AutoUpdate.isVersion(version) && !result.contains(version)) result.add(version);
        }
    }

    private void save() {
        prefs.edit().putString("version", state.active).putBoolean("confirmed", state.confirmed)
            .putInt("attempts", state.attempts).putString("pendingVersion", state.pending).remove("pendingPath")
            .putString("history", android.text.TextUtils.join(",", state.history)).putString("badVersions", android.text.TextUtils.join(",", state.blocked)).commit();
        String path = state.active == null ? null : directory(state.active).getAbsolutePath();
        cap.edit().putString(WebView.CAP_SERVER_PATH, path).commit();
    }

    File directory(String version) { return new File(root, version); }
    boolean valid(String version) {
        if (!AutoUpdate.isNewer(version, state.baked)) return false;
        try {
            WebBundleContract.validatePublishedBundle(directory(version), version);
            return true;
        } catch (IOException error) { return false; }
    }

    private void prune() {
        File[] files = root.listFiles();
        if (files == null) return;
        for (File file : files) {
            String name = file.getName();
            if (AutoUpdate.isVersion(name) && !name.equals(state.active) && !name.equals(state.pending)
                && !state.history.contains(name)) EmbeddedWebBundleState.deleteRecursively(file);
        }
    }

    synchronized String current() { return state.current(); }
    synchronized String pending() { return state.pending; }
    synchronized String active() { return state.active; }
    synchronized boolean accepts(String version) { return state.accepts(version); }
    synchronized boolean blocked(String version) { return state.blocked.contains(version); }

    synchronized JSObject history() {
        return new JSObject().put("active", state.current()).put("baked", state.baked)
            .put("pending", state.pending == null ? JSONObject.NULL : state.pending)
            .put("confirmed", state.confirmed).put("history", new JSONArray(state.history))
            .put("blocked", new JSONArray(state.blocked));
    }

    synchronized void withdraw(String version) {
        if (version.equals(state.pending)) {
            state.pending = null;
            save();
        }
    }

    synchronized boolean stage(String version, String baseline) {
        if (!baseline.equals(state.current()) || !state.accepts(version) || !valid(version)) return false;
        state.pending = version;
        save();
        prune();
        return true;
    }

    synchronized boolean activate(String version) {
        if (!valid(version) || !state.activate(version, 0)) return false;
        save();
        return true;
    }

    synchronized boolean rollback(String target) {
        if (!state.rollback(target, this::valid)) return false;
        save();
        return true;
    }

    synchronized void confirm() {
        if (state.active != null && !state.confirmed) {
            state.confirm();
            save();
        }
    }
}
