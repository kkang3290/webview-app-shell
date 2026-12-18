package org.appshell.kit.clipboard;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "ShellClipboard")
public class ShellClipboardPlugin extends Plugin {
    private static final int MAX_BYTES = 1024 * 1024;

    @PluginMethod
    public void readText(PluginCall call) {
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("剪贴板不可用", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("剪贴板不可用", "UNAVAILABLE");
                return;
            }
            try {
                ClipboardManager manager = getContext().getSystemService(ClipboardManager.class);
                if (manager == null) { call.reject("剪贴板不可用", "UNAVAILABLE"); return; }
                ClipData clip = manager.getPrimaryClip();
                CharSequence text = clip != null && clip.getItemCount() > 0
                    ? clip.getItemAt(0).coerceToText(getContext()) : null;
                call.resolve(new JSObject().put("text", text == null ? "" : text.toString()));
            } catch (RuntimeException e) { call.reject("无法读取剪贴板", "READ_FAILED", e); }
        });
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        String text = call.getString("text");
        if (text == null) { call.reject("需要文本", "INVALID_ARGUMENT"); return; }
        if (text.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            call.reject("文本超过 1 MiB", "TOO_LARGE");
            return;
        }
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("剪贴板不可用", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("剪贴板不可用", "UNAVAILABLE");
                return;
            }
            try {
                ClipboardManager manager = getContext().getSystemService(ClipboardManager.class);
                if (manager == null) { call.reject("剪贴板不可用", "UNAVAILABLE"); return; }
                manager.setPrimaryClip(ClipData.newPlainText("", text));
                call.resolve();
            } catch (RuntimeException e) { call.reject("无法写入剪贴板", "WRITE_FAILED", e); }
        });
    }
}
