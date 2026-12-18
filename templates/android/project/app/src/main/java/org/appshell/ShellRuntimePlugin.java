package org.appshell;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayDeque;
import org.json.JSONArray;
import org.json.JSONException;

@CapacitorPlugin(name = "ShellRuntime")
public final class ShellRuntimePlugin extends Plugin {
    private static final String LAUNCH_RECORDED_EXTRA = "org.appshell.launch_recorded";
    private final ArrayDeque<JSObject> launches = new ArrayDeque<>();
    private ConnectivityManager connectivity;
    private boolean networkRegistered;
    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
            notifyListeners("network", status(caps));
        }
        @Override public void onLost(Network n) {
            notifyListeners("network", currentNetwork());
        }
    };

    @Override public void load() {
        connectivity = getContext().getSystemService(ConnectivityManager.class);
        if (connectivity != null) {
            try {
                connectivity.registerDefaultNetworkCallback(network);
                networkRegistered = true;
            } catch (RuntimeException ignored) {
                networkRegistered = false;
            }
        }
        android.app.Activity activity = getActivity();
        if (activity != null) recordLaunchIntent(activity.getIntent());
    }

    @Override protected void handleOnDestroy() {
        if (connectivity != null && networkRegistered) {
            try {
                connectivity.unregisterNetworkCallback(network);
            } catch (RuntimeException ignored) {
                // Already unregistered or system unavailable.
            } finally {
                networkRegistered = false;
            }
        }
    }

    @PluginMethod public void getInfo(PluginCall call) {
        try { call.resolve(new JSObject(AppShellConfig.RUNTIME_INFO)); }
        catch (JSONException e) { call.reject("Invalid runtime configuration", "INVALID_CONFIG"); }
    }

    @PluginMethod public void openUpdate(PluginCall call) {
        try {
            String url = new JSObject(AppShellConfig.RUNTIME_INFO).getJSONObject("appUpdate").getString("storeUrl");
            android.app.Activity activity = getActivity();
            if (activity == null) { call.reject("无法打开升级入口", "UNAVAILABLE"); return; }
            activity.runOnUiThread(() -> {
                android.app.Activity current = getActivity();
                if (current == null) { call.reject("无法打开升级入口", "UNAVAILABLE"); return; }
                try {
                    current.startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)));
                    call.resolve(new JSObject().put("opened", true));
                } catch (RuntimeException e) { call.reject("无法打开升级入口", "UNAVAILABLE", e); }
            });
        } catch (JSONException e) { call.reject("未配置应用升级", "UNSUPPORTED"); }
    }

    @PluginMethod public void navigation(PluginCall call) {
        String action = call.getString("action", "");
        android.app.Activity activity = getActivity();
        if (activity == null) { call.reject("Activity unavailable", "UNAVAILABLE"); return; }
        activity.runOnUiThread(() -> {
            if (getBridge() == null) { call.reject("Bridge unavailable", "UNAVAILABLE"); return; }
            WebView view = getBridge().getWebView();
            boolean back = view.canGoBack() && !MainActivity.isRootPage(
                view.getUrl(), getBridge().getLocalUrl(), AppShellConfig.ROOT_PAGES);
            boolean forward = view.canGoForward();
            if ("state".equals(action)) {
                call.resolve(new JSObject().put("canGoBack", back).put("canGoForward", forward));
                return;
            }
            Runnable change;
            switch (action) {
                case "back": change = back ? view::goBack : null; break;
                case "forward": change = forward ? view::goForward : null; break;
                case "reload": change = view::reload; break;
                default: call.reject("未知导航操作", "INVALID_ARGUMENT"); return;
            }
            call.resolve(new JSObject().put("performed", change != null));
            if (change != null) view.post(change);
        });
    }

    @PluginMethod public void getDevice(PluginCall call) {
        call.resolve(new JSObject().put("os", "android").put("osVersion", Build.VERSION.RELEASE).put("model", Build.MODEL));
    }

    private JSObject status(NetworkCapabilities caps) {
        String type = "unknown";
        if (caps == null) type = "none";
        else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) type = "wifi";
        else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) type = "cellular";
        else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) type = "ethernet";
        return new JSObject().put("connected", caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
            .put("type", type);
    }

    private JSObject currentNetwork() {
        return status(connectivity == null ? null : connectivity.getNetworkCapabilities(connectivity.getActiveNetwork()));
    }

    @PluginMethod public void getNetwork(PluginCall call) { call.resolve(currentNetwork()); }

    @Override protected void handleOnResume() { notifyListeners("state", new JSObject().put("active", true)); }
    @Override protected void handleOnPause() { notifyListeners("state", new JSObject().put("active", false)); }

    @Override protected void handleOnNewIntent(Intent intent) {
        recordLaunchIntent(intent);
    }

    private void recordLaunchIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        if (intent.getBooleanExtra(LAUNCH_RECORDED_EXTRA, false)) return;
        String path = MainActivity.shortcutPath(intent.getStringExtra(MainActivity.SHORTCUT_PATH_EXTRA), AppShellConfig.SHORTCUTS);
        String url = path != null ? path : intent.getDataString();
        if (url == null) return;
        intent.putExtra(LAUNCH_RECORDED_EXTRA, true);
        synchronized (launches) {
            if (launches.size() >= 32) launches.removeFirst();
            launches.addLast(new JSObject().put("source", path != null ? "shortcut" : "deeplink").put("url", url));
        }
        notifyListeners("launch", new JSObject());
    }

    @PluginMethod public void takeLaunches(PluginCall call) {
        JSONArray entries;
        synchronized (launches) {
            entries = new JSONArray(launches);
            launches.clear();
        }
        call.resolve(new JSObject().put("launches", entries));
    }

    @PluginMethod public void storage(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences("appshell-kv", Context.MODE_PRIVATE);
        String key = call.getString("key");
        String action = call.getString("action", "");
        if ("keys".equals(action)) {
            call.resolve(new JSObject().put("keys", new JSONArray(prefs.getAll().keySet())));
            return;
        }
        if (!"clear".equals(action) && (key == null || key.isEmpty() || key.length() > 256)) {
            call.reject("Invalid key", "INVALID_ARGUMENT");
            return;
        }
        SharedPreferences.Editor editor = prefs.edit();
        switch (action) {
            case "get": call.resolve(new JSObject().put("value", prefs.getString(key, null))); return;
            case "remove": editor.remove(key); break;
            case "clear": editor.clear(); break;
            case "set":
                String value = call.getString("value");
                if (value == null) { call.reject("Missing value", "INVALID_ARGUMENT"); return; }
                editor.putString(key, value);
                break;
            default: call.reject("Invalid action", "INVALID_ARGUMENT"); return;
        }
        if (editor.commit()) call.resolve();
        else call.reject("Storage write failed", "STORAGE_ERROR");
    }
}
