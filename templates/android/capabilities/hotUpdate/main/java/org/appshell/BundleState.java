package org.appshell;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/** 不依赖 Android 的版本选择逻辑。历史版本从新到旧，只记录曾经确认过的版本。 */
final class BundleState {
    final String baked;
    String active;
    String pending;
    boolean confirmed = true;
    int attempts;
    final List<String> history = new ArrayList<>();
    final List<String> blocked = new ArrayList<>();

    BundleState(String baked) { this.baked = baked; }
    String current() { return active == null ? baked : active; }
    boolean accepts(String version) { return AutoUpdate.isNewer(version, current()) && !blocked.contains(version); }

    void confirm() {
        confirmed = true;
        attempts = 0;
    }

    boolean activate(String version, int attempts) {
        if (version == null || !version.equals(pending) || !accepts(version)) return false;
        if (active != null && confirmed) {
            history.add(0, active);
            while (history.size() > 3) history.remove(history.size() - 1);
        }
        active = version;
        pending = null;
        confirmed = false;
        this.attempts = attempts;
        return true;
    }

    boolean rollback(String requested, Predicate<String> valid) {
        if (active == null) return false;
        List<String> available = new ArrayList<>();
        for (String version : history) if (!blocked.contains(version) && valid.test(version)) available.add(version);
        String target = requested == null ? (available.isEmpty() ? "baked" : available.get(0)) : requested;
        int index = "baked".equals(target) ? available.size() : available.indexOf(target);
        if (index < 0) return false;
        blocked.addAll(available.subList(0, index));
        if (!blocked.contains(active)) blocked.add(active);
        while (blocked.size() > 20) blocked.remove(0);
        history.clear();
        if (index < available.size()) history.addAll(available.subList(index + 1, available.size()));
        active = "baked".equals(target) ? null : target;
        pending = null;
        confirm();
        return true;
    }

    void prepare(boolean automatic, Predicate<String> valid) {
        history.removeIf(v -> !AutoUpdate.isNewer(current(), v) || !AutoUpdate.isNewer(v, baked) || blocked.contains(v));
        if (active != null) {
            if (!confirmed) attempts++;
            if (!AutoUpdate.isNewer(active, baked) || blocked.contains(active) || !valid.test(active) || (!confirmed && attempts >= 2)) {
                rollback(null, valid);
                return;
            }
        }
        if (!accepts(pending) || !valid.test(pending)) pending = null;
        if (automatic && pending != null && (active == null || confirmed)) activate(pending, 1);
    }
}
