package org.appshell.kit.secure;

import java.security.GeneralSecurityException;
import java.nio.charset.StandardCharsets;
import java.nio.ByteBuffer;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SealedValue {
    private static final int IV_BYTES = 12;

    static byte[] encrypt(SecretKey key, String name, byte[] value) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(value);
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new GeneralSecurityException();
        return ByteBuffer.allocate(IV_BYTES + encrypted.length).put(iv).put(encrypted).array();
    }

    static byte[] decrypt(SecretKey key, String name, byte[] value) throws GeneralSecurityException {
        if (value.length < IV_BYTES + 16) throw new GeneralSecurityException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, value, 0, IV_BYTES));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return cipher.doFinal(value, IV_BYTES, value.length - IV_BYTES);
    }
}
