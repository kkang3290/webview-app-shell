package org.appshell.kit.clipboard;

import android.content.ClipData;
import android.content.ClipboardManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ShellClipboard")
public class ShellClipboardPlugin extends Plugin {
    @PluginMethod
    public void readText(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                ClipData clip = getContext().getSystemService(ClipboardManager.class).getPrimaryClip();
                CharSequence text = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getText() : null;
                call.resolve(new JSObject().put("text", text == null ? "" : text.toString()));
            } catch (RuntimeException e) { call.reject("无法读取剪贴板", "READ_FAILED", e); }
        });
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        String text = call.getString("text");
        if (text == null) { call.reject("需要文本", "INVALID_ARGUMENT"); return; }
        getActivity().runOnUiThread(() -> {
            try {
                getContext().getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("", text));
                call.resolve();
            } catch (RuntimeException e) { call.reject("无法写入剪贴板", "WRITE_FAILED", e); }
        });
    }
}
