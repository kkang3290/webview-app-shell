package org.appshell;

import static org.junit.Assert.*;
import java.util.List;
import org.junit.Test;
import org.json.JSONObject;

public class BundleStateTest {
    @Test public void rollbackOnlyUsesPreviouslyConfirmedVersions() {
        BundleState state = new BundleState("1.0.0");
        for (int i = 1; i <= 5; i++) {
            state.pending = "1.0." + i;
            assertTrue(state.activate(state.pending, 0));
            state.confirm();
        }
        assertEquals(List.of("1.0.4", "1.0.3", "1.0.2"), state.history);
        assertFalse(state.rollback("1.0.4", v -> false));
        assertEquals("1.0.5", state.active);
        assertTrue(state.rollback("1.0.3", v -> true));
        assertTrue(state.blocked.contains("1.0.5"));
        assertTrue(state.blocked.contains("1.0.4"));
        assertFalse(state.accepts("1.0.5"));
        assertTrue(state.rollback("baked", v -> true));
        assertEquals("1.0.0", state.current());
    }

    @Test public void coldStartRejectsUnconfirmedReleaseBeforeConsideringPending() {
        BundleState state = new BundleState("1.0.0");
        state.pending = "1.0.1";
        state.prepare(true, v -> true);
        state.confirm();
        state.pending = "1.0.2";
        state.prepare(true, v -> true);
        assertEquals("1.0.2", state.current());
        state.pending = "1.0.3";
        state.prepare(true, v -> true);
        assertEquals("1.0.1", state.current());
        assertTrue(state.confirmed);
        assertNull(state.pending);
        state.prepare(false, v -> false);
        assertEquals("1.0.0", state.current());
    }

    @Test public void rolloutAndCompatibilityAreStrictAndInclusive() throws Exception {
        JSONObject latest = new JSONObject("{\"rollout\":25,\"compatibility\":{\"minShellVersion\":\"1.0.9\",\"maxShellVersion\":\"1.0.10\",\"bridgeVersion\":1}}");
        assertEquals("deferred", AutoUpdate.policy(latest, "1.0.10", 25));
        assertNull(AutoUpdate.policy(latest, "1.0.10", 24));
        assertEquals("incompatible", AutoUpdate.policy(latest, "1.0.11", 24));
        latest.put("rollout", "100");
        assertNotNull(AutoUpdate.policy(latest, "1.0.10", 0));
        assertNull(AutoUpdate.policy(new JSONObject(), "1.0.10", 99));
        assertTrue(AutoUpdate.isNewer("999999999999999999999.0.0", "1.0.0"));
    }
}
