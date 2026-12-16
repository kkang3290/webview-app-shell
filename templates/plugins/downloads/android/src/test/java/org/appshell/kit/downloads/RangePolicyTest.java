package org.appshell.kit.downloads;

import org.junit.Test;
import static org.junit.Assert.*;

public class RangePolicyTest {
    @Test public void restartOrContinue() {
        assertEquals(9000000000L, RangePolicy.total(206, "bytes 3000000000-8999999999/9000000000", 3000000000L, 6000000000L));
        assertEquals(200, RangePolicy.total(200, null, 100, 200));
        assertEquals(-1, RangePolicy.total(200, null, 0, -1));
    }

    @Test public void rejectsWrongOffsetAndTruncatedRange() {
        assertThrows(IllegalArgumentException.class, () -> RangePolicy.total(206, "bytes 0-4/5", 1, 5));
        assertThrows(IllegalArgumentException.class, () -> RangePolicy.total(206, "bytes 3-6/9", 3, 4));
        assertThrows(IllegalArgumentException.class, () -> RangePolicy.total(206, "bytes 3-6/7", 3, 2));
        assertThrows(IllegalArgumentException.class, () -> RangePolicy.total(404, null, 0, 100));
    }
}
