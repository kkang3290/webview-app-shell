package org.appshell.kit.pages;

import android.app.Activity;
import android.app.Dialog;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.SimpleAdapter;
import android.widget.TextView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Map;
import java.util.HashMap;
import org.json.JSONObject;

@CapacitorPlugin(name = "ShellPages")
public final class ShellPagesPlugin extends Plugin {
    private Dialog active;

    @PluginMethod public void open(PluginCall call) {
        String title = call.getString("title", "");
        JSArray rows = call.getArray("rows", new JSArray());
        String cancel = call.getString("cancel", "返回");
        if (title.trim().isEmpty() || title.length() > 100 || cancel.length() > 40 ||
                rows.length() < 1 || rows.length() > 100) {
            call.reject("页面参数无效", "INVALID_ARGUMENT");
            return;
        }
        ArrayList<Map<String, String>> items = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || row.optString("title").trim().isEmpty() ||
                    row.optString("title").length() > 100 || row.optString("detail").length() > 500) {
                call.reject("页面行无效", "INVALID_ARGUMENT");
                return;
            }
            Map<String, String> item = new HashMap<>();
            item.put("title", row.optString("title"));
            item.put("detail", row.optString("detail"));
            items.add(item);
        }
        Activity host = getActivity();
        if (host == null || host.isDestroyed() || host.isFinishing()) {
            call.reject("页面暂不可用", "BUSY");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isDestroyed() || host.isFinishing() || active != null) {
                call.reject("页面暂不可用", "BUSY");
                return;
            }
            Dialog page = new Dialog(host, android.R.style.Theme_DeviceDefault_NoActionBar);
            LinearLayout layout = new LinearLayout(page.getContext());
            layout.setOrientation(LinearLayout.VERTICAL);
            LinearLayout header = new LinearLayout(page.getContext());
            Button back = new Button(page.getContext());
            back.setText(cancel);
            back.setOnClickListener(v -> page.dismiss());
            header.addView(back);
            TextView heading = new TextView(page.getContext());
            heading.setText(title);
            heading.setTextSize(20);
            header.setGravity(android.view.Gravity.CENTER_VERTICAL);
            header.addView(heading);
            layout.addView(header);
            ListView list = new ListView(page.getContext());
            list.setAdapter(new SimpleAdapter(page.getContext(), items, android.R.layout.simple_list_item_2,
                new String[] { "title", "detail" }, new int[] { android.R.id.text1, android.R.id.text2 }));
            JSObject result = new JSObject().put("index", JSONObject.NULL);
            list.setOnItemClickListener((parent, view, index, id) -> {
                result.put("index", index);
                page.dismiss();
            });
            layout.addView(list, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
            layout.setFitsSystemWindows(true);
            page.setContentView(layout);
            page.setOnDismissListener(d -> { active = null; call.resolve(result); });
            active = page;
            page.show();
        });
    }

    @Override protected void handleOnDestroy() {
        if (active != null) active.dismiss();
    }
}
