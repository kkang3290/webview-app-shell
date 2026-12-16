package org.appshell;

import static org.junit.Assert.*;
import org.junit.Test;

public class StartupWatchTest {
    @Test public void lateProbeNeverFailsTheNextNavigation() {
        StartupWatch watch = new StartupWatch();
        watch.begin();
        int probe = watch.token();
        watch.begin();
        assertFalse(watch.fail(probe));
        assertTrue(watch.pending());
        assertTrue(watch.complete());
        assertFalse(watch.complete());
        assertFalse(watch.fail(watch.token()));
    }

    @Test public void backgroundInvalidatesProbeAndLateReadinessCanDismissFailure() {
        StartupWatch watch = new StartupWatch();
        watch.begin();
        int probe = watch.token();
        watch.invalidate();
        assertFalse(watch.fail(probe));
        assertTrue(watch.fail(watch.token()));
        assertTrue(watch.failed());
        assertFalse(watch.fail(watch.token()));
        assertTrue(watch.complete());
        assertFalse(watch.failed());
    }

    @Test public void emptyPageDuringLoadIsATimeout() {
        StartupWatch watch = new StartupWatch();
        watch.begin();
        assertEquals("timeout", watch.result("\"blank\""));
        watch.loaded();
        assertEquals("blank", watch.result("\"blank\""));
        watch.begin();
        assertEquals("timeout", watch.result("\"blank\""));
    }

    @Test public void onlyKnownProbeResultsCanEnterTheLog() {
        StartupWatch watch = new StartupWatch();
        watch.begin();
        watch.loaded();
        assertEquals("blank", watch.result("\"blank\""));
        assertEquals("timeout", watch.result("\"private URL\""));
        assertEquals("timeout", watch.result(null));
        assertEquals("content", watch.result("\"content\""));
    }
}
