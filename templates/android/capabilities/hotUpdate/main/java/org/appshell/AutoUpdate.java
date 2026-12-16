package org.appshell;

import java.net.URI;
import java.math.BigInteger;
import org.json.JSONObject;
import org.json.JSONException;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 自动热更新的纯函数部分（不依赖 Android，可在 JVM 单测里跑）。
 */
final class AutoUpdate {
    static final String NEXT_LAUNCH = "next-launch";
    private static final Pattern VERSION = Pattern.compile("^\\d+\\.\\d+\\.\\d+$");
    private static final Pattern SHA256 = Pattern.compile("^([0-9a-fA-F]{64})(\\s|$)");

    static final class Latest {
        final String version;
        final String url;
        final JSONObject data;

        Latest(String version, String url, JSONObject data) {
            this.data = data;
            this.version = version;
            this.url = url;
        }
    }

    private AutoUpdate() {}

    static boolean isVersion(String v) { return v != null && VERSION.matcher(v).matches(); }

    static boolean compatible(JSONObject data, String shell) {
        if (!data.has("compatibility")) return true;
        JSONObject rules = data.optJSONObject("compatibility");
        if (rules == null) return false;
        for (java.util.Iterator<String> keys = rules.keys(); keys.hasNext();) {
            String name = keys.next();
            Object value = rules.opt(name);
            if ("bridgeVersion".equals(name)) {
                if (!(value instanceof Number) || ((Number) value).doubleValue() != 1) return false;
            } else {
                if (!(value instanceof String) || !isVersion((String) value) || !isVersion(shell)) return false;
                if ("minShellVersion".equals(name)) {
                    if (isNewer((String) value, shell)) return false;
                } else if ("maxShellVersion".equals(name)) {
                    if (isNewer(shell, (String) value)) return false;
                } else return false;
            }
        }
        return true;
    }

    static String policy(JSONObject data, String shell, int bucket) {
        if (!compatible(data, shell)) return "incompatible";
        if (!data.has("rollout")) return null;
        Object raw = data.opt("rollout");
        if (!(raw instanceof Number)) return "deferred";
        double percent = ((Number) raw).doubleValue();
        return percent >= 0 && percent <= 100 && percent == Math.floor(percent) && bucket < percent ? null : "deferred";
    }

    /** 按 "." 分段比数值；任何一方不是三段数字就判 false——宁可不更新。 */
    static boolean isNewer(String remote, String local) {
        if (remote == null || local == null || !VERSION.matcher(remote).matches() || !VERSION.matcher(local).matches()) return false;
        String[] a = remote.split("\\.");
        String[] b = local.split("\\.");
        for (int i = 0; i < 3; i++) {
            int diff = new BigInteger(a[i]).compareTo(new BigInteger(b[i]));
            if (diff != 0) return diff > 0;
        }
        return false;
    }

    /** protojson `{ "version": "...", "url": "..." }`：缺省即空串即「没有」。 */
    static Latest parseLatest(String body) {
        if (body == null) return null;
        try {
            JSONObject data = new JSONObject(body);
            Object version = data.opt("version"), url = data.opt("url");
            if (!(version instanceof String) || !isVersion((String) version) || !(url instanceof String) || ((String) url).isEmpty()) return null;
            return new Latest((String) version, (String) url, data);
        } catch (JSONException e) { return null; }
    }

    static String parseSha256(String body) {
        if (body == null) return null;
        Matcher m = SHA256.matcher(body.trim());
        return m.find() ? m.group(1).toLowerCase(java.util.Locale.ROOT) : null;
    }

    /** 绝对地址只认 https；相对路径拼到查询地址的源上。 */
    static String resolveUrl(String raw, String latestUrl) {
        try {
            URI resolved = URI.create(latestUrl).resolve(raw);
            return "https".equals(resolved.getScheme()) ? resolved.toString() : null;
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    static boolean isBad(String badList, String version) {
        if (badList == null || badList.isEmpty() || version == null) return false;
        for (String item : badList.split(",")) if (item.equals(version)) return true;
        return false;
    }

    static String addBad(String badList, String version) {
        Set<String> set = new LinkedHashSet<>();
        if (badList != null && !badList.isEmpty()) for (String item : badList.split(",")) set.add(item);
        if (version != null && VERSION.matcher(version).matches()) set.add(version);
        return String.join(",", set);
    }
}
