package org.appshell.kit.dialogs;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

@CapacitorPlugin(name = "ShellDialogs")
public final class ShellDialogsPlugin extends Plugin {
    private AlertDialog active;

    @PluginMethod public void alert(PluginCall call) { show(call, false, false); }
    @PluginMethod public void confirm(PluginCall call) { show(call, false, true); }
    @PluginMethod public void choose(PluginCall call) { show(call, true, true); }

    private boolean valid(String text, int max) {
        return text != null && !text.trim().isEmpty() && text.length() <= max;
    }

    private void show(PluginCall call, boolean choose, boolean cancellable) {
        String title = call.getString("title", "");
        String message = call.getString("message", "");
        String ok = call.getString("ok", "确定");
        String cancel = call.getString("cancel", "取消");
        JSArray values = call.getArray("choices", new JSArray());
        if (!valid(title, 100) || message.length() > 1000 || !valid(ok, 40) || !valid(cancel, 40) ||
            (choose && (values.length() < 1 || values.length() > 6))) {
            call.reject("对话框参数无效", "INVALID_ARGUMENT");
            return;
        }
        String[] labels = new String[choose ? values.length() : 0];
        for (int i = 0; i < labels.length; i++) {
            if (!(values.opt(i) instanceof String) || !valid(values.optString(i), 40)) {
                call.reject("选项无效", "INVALID_ARGUMENT");
                return;
            }
            labels[i] = values.optString(i);
        }
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("暂时无法打开对话框", "BUSY");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed() || active != null) {
                call.reject("暂时无法打开对话框", "BUSY");
                return;
            }
            Runnable dismiss = () -> call.resolve(choose ? new JSObject().put("index", JSONObject.NULL)
                : new JSObject().put("confirmed", false));
            AlertDialog.Builder builder = new AlertDialog.Builder(host)
                .setCancelable(cancellable).setOnCancelListener(d -> dismiss.run());
            if (choose) {
                if (!message.isEmpty()) {
                    float density = host.getResources().getDisplayMetrics().density;
                    int padH = Math.round(24 * density);
                    int padT = Math.round(18 * density);
                    int padB = Math.round(8 * density);
                    LinearLayout header = new LinearLayout(host);
                    header.setOrientation(LinearLayout.VERTICAL);
                    header.setPadding(padH, padT, padH, padB);
                    TextView titleView = new TextView(host);
                    titleView.setText(title);
                    titleView.setTextSize(20);
                    titleView.setTypeface(null, Typeface.BOLD);
                    TextView messageView = new TextView(host);
                    messageView.setText(message);
                    messageView.setTextSize(14);
                    messageView.setPadding(0, padB, 0, 0);
                    header.addView(titleView);
                    header.addView(messageView);
                    builder.setCustomTitle(header);
                } else {
                    builder.setTitle(title);
                }
                builder.setItems(labels, (d, i) -> call.resolve(new JSObject().put("index", i)));
            } else {
                builder.setTitle(title).setMessage(message).setPositiveButton(ok,
                    (d, i) -> call.resolve(new JSObject().put("confirmed", true)));
            }
            if (cancellable) builder.setNegativeButton(cancel, (d, i) -> dismiss.run());
            active = builder.create();
            active.setOnDismissListener(d -> active = null);
            active.show();
        });
    }

    @Override protected void handleOnDestroy() {
        if (active != null) active.cancel();
    }
}
