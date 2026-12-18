package org.appshell.kit.camera;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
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
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;

@CapacitorPlugin(name = "ShellCamera", permissions = {
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
})
public class ShellCameraPlugin extends Plugin {
    private static final int LIMIT = 10 * 1024 * 1024;
    private static final long STALE_MS = 10 * 60 * 1000L;
    private static final String STATE_OUTPUT = "shell_camera_output";
    private boolean busy;
    private File output;

    @PluginMethod
    public void takePhoto(PluginCall call) {
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("无法打开相机", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("无法打开相机", "UNAVAILABLE");
                return;
            }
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
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            busy = false;
            call.reject("无法打开相机", "UNAVAILABLE");
            return;
        }
        try {
            cleanStaleCaptures();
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
            try {
                byte[] bytes = readLimited(photo, LIMIT);
                if (bytes == null) {
                    bytes = downscaleJpeg(photo, LIMIT);
                    if (bytes == null) { call.reject("照片超过 10 MiB", "TOO_LARGE"); return; }
                } else if (bytes.length == 0) {
                    call.reject("未取得照片", "INVALID_RESULT");
                    return;
                }
                call.resolve(new JSObject().put("mimeType", "image/jpeg").put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)));
            } catch (IOException e) {
                call.reject("读取照片失败", "READ_FAILED", e);
            } finally { photo.delete(); }
        });
    }

    private void cleanStaleCaptures() {
        File cacheDir = getContext().getCacheDir();
        File[] files = cacheDir == null ? null : cacheDir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - STALE_MS;
        for (File f : files) {
            String name = f.getName();
            if (f.isFile() && name.startsWith("capture-") && name.endsWith(".jpg") && f.lastModified() < cutoff) {
                f.delete();
            }
        }
    }

    private static byte[] readLimited(File photo, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream input = new FileInputStream(photo)) {
            byte[] buffer = new byte[16384];
            for (int count; (count = input.read(buffer)) != -1; ) {
                if (out.size() + count > limit) return null;
                out.write(buffer, 0, count);
            }
        }
        return out.toByteArray();
    }

    private static byte[] downscaleJpeg(File photo, int limit) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(photo.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("无法解码照片");
        for (int sample = 1; sample <= 16; sample *= 2) {
            Bitmap bitmap = null;
            try {
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = sample;
                bitmap = BitmapFactory.decodeFile(photo.getAbsolutePath(), opts);
                if (bitmap == null) continue;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out) && out.size() > 0 && out.size() <= limit) {
                    return out.toByteArray();
                }
            } catch (OutOfMemoryError ignored) {
                // 采样率加倍后重试
            } finally {
                if (bitmap != null) bitmap.recycle();
            }
        }
        return null;
    }

    @Override protected Bundle saveInstanceState() {
        Bundle state = super.saveInstanceState();
        if (state == null) state = new Bundle();
        if (output != null) state.putString(STATE_OUTPUT, output.getAbsolutePath());
        return state;
    }

    @Override protected void restoreState(Bundle state) {
        super.restoreState(state);
        if (state == null) return;
        String path = state.getString(STATE_OUTPUT);
        if (path == null || path.isEmpty()) return;
        try {
            File cache = getContext().getCacheDir().getCanonicalFile();
            File candidate = new File(path).getCanonicalFile();
            if (cache.equals(candidate.getParentFile()) && candidate.getName().startsWith("capture-")) {
                output = candidate;
                busy = true;
            }
        } catch (IOException ignored) {}
    }

    private void clear() {
        if (output != null) output.delete();
        output = null;
        busy = false;
    }

    @Override protected void handleOnDestroy() {
        Activity host = getActivity();
        if (host == null || host.isFinishing()) clear();
    }
}
