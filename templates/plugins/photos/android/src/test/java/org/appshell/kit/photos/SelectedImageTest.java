package org.appshell.kit.photos;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import org.junit.Test;
import static org.junit.Assert.*;

public class SelectedImageTest {
    @Test public void handlesUnknownLengthsAndEmptyStreams() throws IOException {
        byte[] bytes = {1, 2, 3};
        assertArrayEquals(bytes, SelectedImage.read(new ByteArrayInputStream(bytes) {
            @Override public int available() { return 0; }
        }));
        assertThrows(IOException.class, () -> SelectedImage.read(new ByteArrayInputStream(new byte[0])));
    }

    @Test public void stopsAtSizeLimit() throws IOException {
        int limit = 10 * 1024 * 1024;
        assertEquals(limit, SelectedImage.read(new ByteArrayInputStream(new byte[limit])).length);
        ByteArrayInputStream large = new ByteArrayInputStream(new byte[limit * 2]);
        assertThrows(SelectedImage.TooLarge.class, () -> SelectedImage.read(large));
        assertTrue(large.available() >= limit - 8192);
    }
}
