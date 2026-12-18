package org.appshell.kit.photos;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

@CapacitorPlugin(name = "ShellPhotos")
public class ShellPhotosPlugin extends Plugin {
    private boolean busy;

    @PluginMethod
    public void pick(PluginCall call) {
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("没有可用的选图器", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("没有可用的选图器", "UNAVAILABLE");
                return;
            }
            if (busy) { call.reject("已有选择器打开", "BUSY"); return; }
            busy = true;
            Intent pick = Build.VERSION.SDK_INT >= 33 ? new Intent(MediaStore.ACTION_PICK_IMAGES)
                : new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
            try {
                startActivityForResult(call, pick.setType("image/*"), "selected");
            } catch (RuntimeException e) {
                busy = false;
                call.reject("没有可用的选图器", "UNAVAILABLE", e);
            }
        });
    }

    @ActivityCallback
    private void selected(PluginCall call, ActivityResult result) {
        busy = false;
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            call.reject("已取消选图", "CANCELLED");
            return;
        }
        execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            try {
                String mime = resolver.getType(uri);
                if (mime == null || !mime.matches("image/(jpeg|png|webp|heic|heif|gif|avif)")) {
                    call.reject("不支持的图片类型", "UNSUPPORTED");
                    return;
                }
                try (InputStream input = resolver.openInputStream(uri)) {
                    byte[] bytes = SelectedImage.read(input);
                    call.resolve(new JSObject().put("mimeType", mime).put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)));
                }
            } catch (SelectedImage.TooLarge e) {
                call.reject("图片超过 10 MiB", "TOO_LARGE");
            } catch (IOException | RuntimeException e) {
                call.reject("无法读取图片", "READ_FAILED", e);
            }
        });
    }
}

final class SelectedImage {
    static final class TooLarge extends IOException {}

    static byte[] read(InputStream input) throws IOException {
        if (input == null) throw new IOException("缺少输入流");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int count; (count = input.read(buffer)) != -1; ) {
            if (out.size() + count > 10 * 1024 * 1024) throw new TooLarge();
            out.write(buffer, 0, count);
        }
        if (out.size() == 0) throw new IOException("图片为空");
        return out.toByteArray();
    }
}
