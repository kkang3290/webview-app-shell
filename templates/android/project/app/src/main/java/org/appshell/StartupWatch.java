package org.appshell;

/** 每次主文档加载、进入后台或收到确认都使旧的异步探测失效。只在 UI 线程使用。 */
final class StartupWatch {
    private enum Phase { IDLE, PENDING, FAILED, COMPLETE }
    private Phase phase = Phase.IDLE;
    private int generation;
    private boolean loaded;

    void loaded() { loaded = true; }

    int token() { return generation; }
    void invalidate() { generation++; }
    boolean pending() { return phase == Phase.PENDING; }
    boolean failed() { return phase == Phase.FAILED; }

    void begin() {
        invalidate();
        loaded = false;
        phase = Phase.PENDING;
    }

    boolean fail(int token) {
        if (token != generation || !pending()) return false;
        invalidate();
        phase = Phase.FAILED;
        return true;
    }

    boolean complete() {
        if (!pending() && !failed()) return false;
        invalidate();
        phase = Phase.COMPLETE;
        return true;
    }

    String result(String json) {
        if ("\"content\"".equals(json)) return "content";
        if (loaded && "\"blank\"".equals(json)) return "blank";
        if ("\"hidden\"".equals(json)) return "hidden";
        if ("\"inconclusive\"".equals(json)) return "inconclusive";
        return "timeout";
    }
}
