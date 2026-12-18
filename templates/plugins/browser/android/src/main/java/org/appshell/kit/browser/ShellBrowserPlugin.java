package org.appshell.kit.browser;

import android.app.Activity;
import android.net.Uri;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;

@CapacitorPlugin(name = "ShellBrowser")
public final class ShellBrowserPlugin extends Plugin {
    @PluginMethod public void open(PluginCall call) {
        String url = call.getString("url", "");
        String target;
        try {
            URI uri = URI.create(url);
            if (uri.getHost() == null || uri.getUserInfo() != null ||
                !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) {
                throw new IllegalArgumentException();
            }
            target = uri.toASCIIString();
        } catch (IllegalArgumentException e) {
            call.reject("无效的网页地址", "INVALID_ARGUMENT");
            return;
        }
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("无法打开浏览器", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("无法打开浏览器", "UNAVAILABLE");
                return;
            }
            try {
                CustomTabsIntent tab = new CustomTabsIntent.Builder().setShowTitle(true).build();
                tab.launchUrl(host, Uri.parse(target));
                call.resolve(new JSObject().put("presented", true));
            } catch (RuntimeException e) {
                call.reject("无法打开浏览器", "UNAVAILABLE", e);
            }
        });
    }
}
