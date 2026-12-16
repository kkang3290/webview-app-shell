package org.appshell.kit.secure;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Test;
import static org.junit.Assert.*;

public class SealedValueTest {
    @Test public void eachWriteUsesFreshIvAndAuthenticatesTheEntry() throws Exception {
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] text = "本地示例".getBytes(StandardCharsets.UTF_8);
        byte[] sealed = SealedValue.encrypt(key, "test:one", text);
        assertFalse(Arrays.equals(sealed, SealedValue.encrypt(key, "test:one", text)));
        assertArrayEquals(text, SealedValue.decrypt(key, "test:one", sealed));
        assertThrows(java.security.GeneralSecurityException.class, () -> SealedValue.decrypt(key, "test:two", sealed));
        sealed[sealed.length - 1] ^= 1;
        assertThrows(java.security.GeneralSecurityException.class, () -> SealedValue.decrypt(key, "test:one", sealed));
    }
}
