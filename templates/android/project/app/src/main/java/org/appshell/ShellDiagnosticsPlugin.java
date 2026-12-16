package org.appshell;

import android.app.AlertDialog;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.os.Build;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.widget.Toast;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "ShellDiagnostics")
public final class ShellDiagnosticsPlugin extends Plugin {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Handler historyUI = new Handler(Looper.getMainLooper());
    private final StartupWatch watch = new StartupWatch();
    private SharedPreferences prefs;
    private JSONArray entries;
    private JSObject report;
    private AlertDialog dialog;
    private long start;
    private boolean foreground;
    private boolean rendererGone;

    @Override public void load() {
        prefs = getContext().getSharedPreferences("appshell-startup", Context.MODE_PRIVATE);
        try { entries = new JSONArray(prefs.getString("events", "[]")); }
        catch (JSONException ignored) { entries = new JSONArray(); }
        try {
            JSONObject runtime = new JSONObject(AppShellConfig.RUNTIME_INFO);
            report = new JSObject(runtime.getJSONObject("diagnostics"), new String[]{"readiness", "startupTimeoutMs"})
                .put("schemaVersion", 1).put("events", entries)
                .put("app", new JSObject(runtime, new String[]{"appId", "platform", "version", "build", "environment"}));
        } catch (JSONException error) { throw new IllegalStateException(error); }
        if (Build.VERSION.SDK_INT >= 30) previousExits();
    }

    private void record(String event) {
        append(event, System.currentTimeMillis(), SystemClock.elapsedRealtime() - start);
    }

    private void append(String event, long at, long elapsedMs) {
        while (entries.length() >= 64) entries.remove(0);
        entries.put(new JSObject().put("event", event).put("at", at).put("elapsedMs", elapsedMs));
        prefs.edit().putString("events", entries.toString()).apply();
    }

    // 仅查询本应用主进程，第一次启用时建立时间边界，清空记录后也不补录此前事件。
    @android.annotation.TargetApi(30)
    private void previousExits() {
        long until = System.currentTimeMillis();
        long after = prefs.getLong("exitsAfter", until);
        prefs.edit().putLong("exitsAfter", until).apply();
        if (after >= until) return;
        Context context = getContext().getApplicationContext();
        execute(() -> {
            try {
                String name = context.getPackageName();
                java.util.List<ApplicationExitInfo> history = context.getSystemService(ActivityManager.class)
                    .getHistoricalProcessExitReasons(name, 0, 16);
                for (int i = history.size() - 1; i >= 0; i--) {
                    ApplicationExitInfo item = history.get(i);
                    long at = item.getTimestamp();
                    if (at <= after || at > until || !name.equals(item.getProcessName())) continue;
                    String event;
                    switch (item.getReason()) {
                        case ApplicationExitInfo.REASON_CRASH:
                        case ApplicationExitInfo.REASON_CRASH_NATIVE: event = "native_crash"; break;
                        case ApplicationExitInfo.REASON_ANR: event = "native_hang"; break;
                        default: continue;
                    }
                    historyUI.post(() -> {
                        if (prefs.getLong("exitsAfter", 0) == until) append(event, at, 0);
                    });
                }
            } catch (RuntimeException ignored) { /* 无法读取系统历史时继续启动 */ }
        });
    }

    final WebViewListener listener = new WebViewListener() {
        @Override public void onPageStarted(WebView webView) {
            cancel();
            watch.begin();
            start = SystemClock.elapsedRealtime();
            record("navigation");
            schedule();
        }

        @Override public void onPageLoaded(WebView webView) {
            watch.loaded();
            if (start != 0) record("loaded");
            if (!watch.failed() || !foreground || rendererGone) return;
            int token = watch.token();
            webView.evaluateJavascript(AppShellConfig.STARTUP_PROBE, json -> {
                if (watch.token() == token && "content".equals(watch.result(json))) complete("content");
            });
        }

        @Override public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
            // 原 WebView 已不可重用。由用户选择重建整个 Activity 或退出。
            rendererGone = true;
            if (webView.getParent() instanceof ViewGroup) ((ViewGroup) webView.getParent()).removeView(webView);
            webView.destroy();
            cancel();
            watch.begin();
            if (start == 0) start = SystemClock.elapsedRealtime();
            fail(watch.token(), detail.didCrash() ? "renderer_crash" : "renderer_gone");
            return true;
        }
    };

    private void cancel() {
        watch.invalidate();
        ui.removeCallbacksAndMessages(null);
        if (dialog != null) { dialog.dismiss(); dialog = null; }
    }

    private void schedule() {
        if (!foreground || !watch.pending()) return;
        int token = watch.token();
        ui.postDelayed(() -> {
            if (watch.token() != token) return;
            ui.postDelayed(() -> fail(token, "unresponsive"), 2000);
            getBridge().getWebView().evaluateJavascript(AppShellConfig.STARTUP_PROBE, json -> {
                if (watch.token() != token) return;
                String result = watch.result(json);
                if ("hidden".equals(result)) { cancel(); schedule(); }
                else if ("content".equals(result) || "inconclusive".equals(result)) complete(result);
                else fail(token, result);
            });
        }, AppShellConfig.STARTUP_TIMEOUT_MS);
    }

    private void complete(String event) {
        if (!rendererGone && watch.complete()) { cancel(); record(event); }
    }

    private void fail(int token, String reason) {
        if (!watch.fail(token)) return;
        cancel();
        record(reason);
        showFailure();
    }

    private void showFailure() {
        if (!foreground || getActivity().isFinishing() || dialog != null) return;
        dialog = new AlertDialog.Builder(getActivity())
            .setTitle("页面未能正常启动")
            .setMessage("重新加载首页可能丢失未保存的内容。")
            .setCancelable(false)
            .setPositiveButton("重新加载", (d, button) -> {
                watch.complete();
                record("retry");
                if (rendererGone) getActivity().recreate();
                else getBridge().getWebView().loadUrl(getBridge().getAppUrl());
            })
            .setNegativeButton(rendererGone ? "退出" : "继续等待", (d, button) -> {
                if (rendererGone) getActivity().finish();
                else { watch.complete(); record("wait"); }
            })
            .setNeutralButton("复制诊断", null)
            .show();
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v -> {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            clipboard.setPrimaryClip(ClipData.newPlainText("App Shell", report.toString()));
            Toast.makeText(getContext(), "已复制诊断信息", Toast.LENGTH_SHORT).show();
        });
    }

    @Override protected void handleOnResume() {
        foreground = true;
        if (watch.failed()) showFailure();
        else schedule();
    }

    @Override protected void handleOnPause() { foreground = false; cancel(); }
    @Override protected void handleOnDestroy() {
        foreground = false;
        historyUI.removeCallbacksAndMessages(null);
        cancel();
    }

    @PluginMethod public void markReady(PluginCall call) {
        getActivity().runOnUiThread(() -> { complete("ready"); call.resolve(); });
    }

    @PluginMethod public void getReport(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(report));
    }

    @PluginMethod public void clear(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            entries = new JSONArray();
            report.put("events", entries);
            prefs.edit().clear().putLong("exitsAfter", System.currentTimeMillis()).apply();
            call.resolve();
        });
    }
}
