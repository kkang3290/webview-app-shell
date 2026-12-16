package org.appshell.kit.share;

import org.junit.Test;
import static org.junit.Assert.*;

public class ShareContentTest {
    @Test public void combinesLinkAndText() {
        assertEquals("描述\nhttps://example.com/", ShareContent.text("描述", "https://example.com/"));
        assertEquals("https://example.com", ShareContent.text(null, "https://example.com"));
        assertEquals("", ShareContent.text(null, null));
        assertThrows(IllegalArgumentException.class, () -> ShareContent.text("x", "file:///image"));
        assertThrows(IllegalArgumentException.class, () -> ShareContent.text("x", "http://"));
    }

    @Test public void usesKnownImageExtensionsOnly() {
        assertEquals("jpg", ShareContent.extension("image/jpeg"));
        assertEquals("webp", ShareContent.extension("image/webp"));
        assertThrows(IllegalArgumentException.class, () -> ShareContent.extension("image/svg+xml"));
    }
}
