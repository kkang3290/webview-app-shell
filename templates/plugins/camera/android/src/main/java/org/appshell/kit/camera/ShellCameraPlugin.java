package org.appshell.kit.camera;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;

@CapacitorPlugin(name = "ShellCamera", permissions = {
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
})
public class ShellCameraPlugin extends Plugin {
    private boolean busy;
    private File output;

    @PluginMethod
    public void takePhoto(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (busy) { call.reject("正在拍照", "BUSY"); return; }
            busy = true;
            if (getPermissionState("camera") == PermissionState.GRANTED) authorized(call);
            else requestPermissionForAlias("camera", call, "authorized");
        });
    }

    @PermissionCallback
    private void authorized(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            busy = false;
            call.reject("未允许使用相机", "PERMISSION_DENIED");
            return;
        }
        try {
            output = File.createTempFile("capture-", ".jpg", getContext().getCacheDir());
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", output);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            intent.setClipData(ClipData.newRawUri("photo", uri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, intent, "captured");
        } catch (IOException | RuntimeException e) {
            clear();
            call.reject("无法打开相机", "UNAVAILABLE", e);
        }
    }

    @ActivityCallback
    private void captured(PluginCall call, ActivityResult result) {
        File photo = output;
        output = null;
        busy = false;
        if (call == null || result.getResultCode() != Activity.RESULT_OK || photo == null) {
            if (photo != null) photo.delete();
            if (call != null) call.reject("未完成拍照", photo == null ? "INVALID_RESULT" : "CANCELLED");
            return;
        }
        execute(() -> {
            try (DataInputStream input = new DataInputStream(new FileInputStream(photo))) {
                long size = photo.length();
                if (size == 0) { call.reject("未取得照片", "INVALID_RESULT"); return; }
                if (size > 10 * 1024 * 1024) { call.reject("照片超过 10 MiB", "TOO_LARGE"); return; }
                byte[] bytes = new byte[(int) size];
                input.readFully(bytes);
                call.resolve(new JSObject().put("mimeType", "image/jpeg").put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)));
            } catch (IOException e) {
                call.reject("读取照片失败", "READ_FAILED", e);
            } finally { photo.delete(); }
        });
    }

    private void clear() {
        if (output != null) output.delete();
        output = null;
        busy = false;
    }

    @Override protected void handleOnDestroy() { clear(); }
}
