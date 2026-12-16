package org.appshell.kit.browser;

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
        try {
            URI uri = URI.create(url);
            if (uri.getHost() == null || uri.getUserInfo() != null ||
                !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) {
                throw new IllegalArgumentException();
            }
        } catch (IllegalArgumentException e) {
            call.reject("无效的网页地址", "INVALID_ARGUMENT");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                CustomTabsIntent tab = new CustomTabsIntent.Builder().setShowTitle(true).build();
                tab.launchUrl(getActivity(), Uri.parse(url));
                call.resolve(new JSObject().put("presented", true));
            } catch (RuntimeException e) {
                call.reject("无法打开浏览器", "UNAVAILABLE", e);
            }
        });
    }
}
