package org.appshell.kit.secure;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.json.JSONObject;

@CapacitorPlugin(name = "ShellSecureStorage")
public final class SecureStoragePlugin extends Plugin {
    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "org.appshell.secure.v1";

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create) throw new IOException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    private void perform(PluginCall call, String action) {
        execute(() -> {
            synchronized (SecureStoragePlugin.class) {
                if ("isAvailable".equals(action)) {
                    boolean available;
                    try { available = key(true) != null; } catch (Exception error) { available = false; }
                    call.resolve(new JSObject().put("available", available));
                    return;
                }
                String name = call.getString("key");
                if (name == null || !name.matches("[A-Za-z0-9_.:-]{1,256}")) {
                    call.reject("无效的键名", "INVALID_ARGUMENT");
                    return;
                }
                try {
                    File dir = new File(getContext().getNoBackupFilesDir(), "appshell-secure");
                    if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException();
                    byte[] digest = MessageDigest.getInstance("SHA-256").digest(name.getBytes(StandardCharsets.UTF_8));
                    File path = new File(dir, Base64.encodeToString(digest, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING));
                    AtomicFile file = new AtomicFile(path);
                    if ("remove".equals(action)) {
                        file.delete();
                        if (path.exists()) throw new IOException();
                    } else if ("get".equals(action)) {
                        if (!path.exists() && !new File(path.getPath() + ".bak").exists()) {
                            call.resolve(new JSObject().put("value", JSONObject.NULL));
                            return;
                        }
                        byte[] value = SealedValue.decrypt(key(false), name, file.readFully());
                        call.resolve(new JSObject().put("value", new String(value, StandardCharsets.UTF_8)));
                        return;
                    } else {
                        String raw = call.getString("value");
                        if (raw == null) { call.reject("需要文本", "INVALID_ARGUMENT"); return; }
                        byte[] bytes = raw.getBytes(StandardCharsets.UTF_8);
                        if (bytes.length > 4096) { call.reject("数据过大", "TOO_LARGE"); return; }
                        byte[] sealed = SealedValue.encrypt(key(true), name, bytes);
                        FileOutputStream out = file.startWrite();
                        try { out.write(sealed); file.finishWrite(out); }
                        catch (Exception error) { file.failWrite(out); throw error; }
                    }
                    call.resolve();
                } catch (Exception error) { call.reject("安全存储操作失败", "STORAGE_ERROR"); }
            }
        });
    }

    @PluginMethod public void isAvailable(PluginCall call) { perform(call, "isAvailable"); }
    @PluginMethod public void get(PluginCall call) { perform(call, "get"); }
    @PluginMethod public void set(PluginCall call) { perform(call, "set"); }
    @PluginMethod public void remove(PluginCall call) { perform(call, "remove"); }
}
