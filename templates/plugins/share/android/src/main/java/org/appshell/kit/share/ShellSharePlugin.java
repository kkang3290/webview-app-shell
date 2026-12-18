package org.appshell.kit.share;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "ShellShare")
public class ShellSharePlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String mime = call.getString("mimeType");
        String data = call.getString("data");
        String title = call.getString("title");
        Intent send = new Intent(Intent.ACTION_SEND);
        File image = null;
        try {
            if (title != null && title.length() > 256) throw new IllegalArgumentException("分享标题过长");
            String text = ShareContent.text(call.getString("text"), call.getString("url"));
            if (text.isEmpty() && data == null) throw new IllegalArgumentException();
            if (title != null) send.putExtra(Intent.EXTRA_SUBJECT, title);
            if (!text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
            if (data == null) send.setType("text/plain");
            else {
                String extension = ShareContent.extension(mime);
                if (data.length() > 13981016) { call.reject("图片超过 10 MiB", "TOO_LARGE"); return; }
                byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
                if (bytes.length == 0) throw new IllegalArgumentException();
                if (bytes.length > 10485760) { call.reject("图片超过 10 MiB", "TOO_LARGE"); return; }
                image = temporaryFile(extension);
                try (FileOutputStream out = new FileOutputStream(image)) { out.write(bytes); }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", image);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.setClipData(ClipData.newRawUri("image", uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
        } catch (IllegalArgumentException | IOException e) {
            if (image != null) image.delete();
            call.reject("无法准备分享内容", e instanceof IOException ? "WRITE_FAILED" : "INVALID_ARGUMENT", e);
            return;
        }

        File attachment = image;
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            if (attachment != null) attachment.delete();
            call.reject("无法打开系统分享", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                if (attachment != null) attachment.delete();
                call.reject("无法打开系统分享", "UNAVAILABLE");
                return;
            }
            try {
                host.startActivity(Intent.createChooser(send, title));
                call.resolve(new JSObject().put("presented", true));
            } catch (RuntimeException e) {
                if (attachment != null) attachment.delete();
                call.reject("无法打开系统分享", "UNAVAILABLE", e);
            }
        });
    }

    // 接收方可能在选择器关闭后才读取文件，下一次分享图片时清掉一天前的缓存。
    private File temporaryFile(String extension) throws IOException {
        File dir = new File(getContext().getCacheDir(), "shell-share");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建分享目录");
        File[] old = dir.listFiles();
        long cutoff = System.currentTimeMillis() - 86400000L;
        if (old != null) for (File file : old) if (file.lastModified() < cutoff) file.delete();
        return File.createTempFile("image-", "." + extension, dir);
    }
}

final class ShareContent {
    static String text(String text, String url) {
        if (text != null && text.getBytes(StandardCharsets.UTF_8).length > 65536) {
            throw new IllegalArgumentException("分享文本过长");
        }
        String message = text == null ? "" : text;
        if (url == null) return message;
        URI uri = URI.create(url);
        if (uri.getHost() == null || uri.getUserInfo() != null
            || !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) {
            throw new IllegalArgumentException("需要 HTTP 或 HTTPS 链接");
        }
        return message.isEmpty() ? url : message + "\n" + url;
    }

    static String extension(String mime) {
        if (mime == null || !mime.matches("image/(jpeg|png|webp|heic|heif|gif|avif)")) {
            throw new IllegalArgumentException("图片类型无效");
        }
        return "image/jpeg".equals(mime) ? "jpg" : mime.substring("image/".length());
    }
}
