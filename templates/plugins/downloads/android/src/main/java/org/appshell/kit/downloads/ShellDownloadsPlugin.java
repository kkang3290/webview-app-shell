package org.appshell.kit.downloads;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ShellDownloads")
public final class ShellDownloadsPlugin extends Plugin {
    @Override public void load() {
        execute(() -> DownloadStore.restore(getContext()));
    }

    private void perform(PluginCall call, String action) {
        try {
            call.resolve(DownloadStore.perform(getContext(), action, call.getData()));
        } catch (IllegalArgumentException e) {
            call.reject("下载操作失败", e.getMessage());
        } catch (Exception e) {
            call.reject("下载服务不可用", "DOWNLOAD_ERROR", e);
        }
    }

    @PluginMethod public void enqueue(PluginCall call) { perform(call, "enqueue"); }
    @PluginMethod public void list(PluginCall call) { perform(call, "list"); }
    @PluginMethod public void get(PluginCall call) { perform(call, "get"); }
    @PluginMethod public void pause(PluginCall call) { perform(call, "pause"); }
    @PluginMethod public void resume(PluginCall call) { perform(call, "resume"); }
    @PluginMethod public void cancel(PluginCall call) { perform(call, "cancel"); }
    @PluginMethod public void remove(PluginCall call) { perform(call, "remove"); }
}
