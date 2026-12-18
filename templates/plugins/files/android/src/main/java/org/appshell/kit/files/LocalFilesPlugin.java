package org.appshell.kit.files;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONArray;

@CapacitorPlugin(name = "LocalFiles")
public final class LocalFilesPlugin extends Plugin {
    private static final int LIMIT = 10 * 1024 * 1024;

    private File directory() throws IOException {
        File root = new File(getContext().getFilesDir(), "appshell-files");
        if (!root.mkdirs() && !root.isDirectory()) throw new IOException();
        return root;
    }

    private File file(String name) throws IOException {
        if (!name.matches("[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}") || name.endsWith(".")) throw new IOException();
        File file = new File(directory().getCanonicalFile(), name);
        if (!file.getCanonicalFile().equals(file.getAbsoluteFile())) throw new IOException();
        return file;
    }

    @PluginMethod public void save(PluginCall call) {
        String data = call.getString("data");
        if (data == null || data.length() > 4 * ((LIMIT + 2) / 3)) {
            call.reject("Invalid file data", "INVALID_ARGUMENT");
            return;
        }
        try {
            File file = file(call.getString("name", ""));
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            if (bytes.length > LIMIT) throw new IllegalArgumentException();
            File tmp = File.createTempFile(".pending-", ".tmp", file.getParentFile());
            try {
                try (FileOutputStream out = new FileOutputStream(tmp)) {
                    out.write(bytes);
                    out.getFD().sync();
                }
                if (!tmp.renameTo(file)) throw new IOException();
            } finally { tmp.delete(); }
            call.resolve(new JSObject().put("path", file.getAbsolutePath()));
        } catch (IOException | IllegalArgumentException error) { call.reject("Unable to save file", "FILE_ERROR"); }
    }

    @PluginMethod public void read(PluginCall call) {
        try {
            File file = file(call.getString("name", ""));
            if (!file.isFile()) throw new IOException();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream input = new FileInputStream(file)) {
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1; ) {
                    if (out.size() + count > LIMIT) throw new IOException();
                    out.write(buffer, 0, count);
                }
            }
            call.resolve(new JSObject().put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)));
        } catch (IOException error) { call.reject("Unable to read file", "FILE_ERROR"); }
    }

    @PluginMethod public void list(PluginCall call) {
        try {
            String[] names = directory().list();
            if (names == null) throw new IOException();
            JSONArray entries = new JSONArray();
            for (String name : names) {
                if (name.startsWith(".")) continue;
                try {
                    if (file(name).isFile()) entries.put(name);
                } catch (IOException ignored) { /* 跳过非法文件名或符号链接 */ }
            }
            call.resolve(new JSObject().put("names", entries));
        } catch (IOException error) { call.reject("Unable to list files", "FILE_ERROR"); }
    }

    @PluginMethod public void preview(PluginCall call) {
        try {
            File source = file(call.getString("name", ""));
            if (!source.isFile()) { call.reject("文件不存在", "NOT_FOUND"); return; }
            String name = source.getName().toLowerCase(java.util.Locale.ROOT);
            if (!name.matches(".*[.](pdf|txt|png|jpe?g|webp|gif)")) {
                call.reject("不支持的文件类型", "UNSUPPORTED");
                return;
            }
            String ext = name.substring(name.lastIndexOf('.') + 1);
            String mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (mime == null) {
                mime = switch (ext) {
                    case "pdf" -> "application/pdf";
                    case "txt" -> "text/plain";
                    case "png" -> "image/png";
                    case "jpg", "jpeg" -> "image/jpeg";
                    case "webp" -> "image/webp";
                    case "gif" -> "image/gif";
                    default -> "application/octet-stream";
                };
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", source);
            Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Activity host = getActivity();
            if (host == null || host.isFinishing() || host.isDestroyed()) {
                call.reject("没有可用的查看器", "UNAVAILABLE");
                return;
            }
            host.runOnUiThread(() -> {
                if (host.isFinishing() || host.isDestroyed()) {
                    call.reject("没有可用的查看器", "UNAVAILABLE");
                    return;
                }
                try {
                    host.startActivity(intent);
                    call.resolve(new JSObject().put("presented", true));
                } catch (RuntimeException e) { call.reject("没有可用的查看器", "UNAVAILABLE", e); }
            });
        } catch (IOException | IllegalArgumentException e) { call.reject("无法预览文件", "FILE_ERROR"); }
    }

    @PluginMethod public void stat(PluginCall call) {
        try {
            File source = file(call.getString("name", ""));
            if (!source.isFile()) { call.reject("文件不存在", "NOT_FOUND"); return; }
            call.resolve(new JSObject().put("name", source.getName()).put("size", source.length())
                .put("modifiedAt", source.lastModified()));
        } catch (IOException e) { call.reject("读取文件信息失败", "FILE_ERROR"); }
    }

    @PluginMethod public void rename(PluginCall call) {
        try {
            File source = file(call.getString("name", ""));
            File target = file(call.getString("to", ""));
            if (!source.isFile()) { call.reject("文件不存在", "NOT_FOUND"); return; }
            if (target.exists()) { call.reject("目标文件已存在", "ALREADY_EXISTS"); return; }
            if (!source.renameTo(target)) throw new IOException();
            call.resolve(new JSObject().put("path", target.getAbsolutePath()));
        } catch (IOException e) { call.reject("重命名失败", "FILE_ERROR"); }
    }

    @PluginMethod public void remove(PluginCall call) {
        try {
            File file = file(call.getString("name", ""));
            if (file.exists() && !file.delete()) throw new IOException();
            call.resolve();
        } catch (IOException error) { call.reject("Unable to remove file", "FILE_ERROR"); }
    }
}
