package org.appshell;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public class BackgroundJobsPluginTest {
    @Test public void onlyPublicFieldsCrossTheBridge() throws Exception {
        JSONObject job = new JSONObject().put("id", "news").put("source", "feed")
            .put("dueAt", 1900000000000L).put("state", "completed").put("data", new JSONObject().put("n", 3))
            .put("token", "instance").put("slot", 1234).put("url", "https://example.org/news");
        JSONObject result = BackgroundJobsPlugin.snapshot(job);
        assertEquals(5, result.length());
        assertEquals(3, result.getJSONObject("data").getInt("n"));
        assertEquals(1900000000000L, result.getLong("dueAt"));
        assertFalse(result.has("token") || result.has("url") || result.has("slot"));
    }

    @Test public void checkpointHasNoNetworkSource() throws Exception {
        JSONObject job = new JSONObject().put("id", "later").put("source", JSONObject.NULL)
            .put("dueAt", 10000).put("state", "scheduled").put("data", JSONObject.NULL);
        JSONObject result = BackgroundJobsPlugin.snapshot(job);
        assertTrue(result.has("source") && result.isNull("source"));
        assertTrue(result.has("data") && result.isNull("data"));
    }
}
