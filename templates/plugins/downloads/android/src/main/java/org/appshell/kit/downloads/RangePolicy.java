package org.appshell.kit.downloads;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class RangePolicy {
    private static final Pattern RANGE = Pattern.compile("bytes ([0-9]+)-([0-9]+)/([0-9]+)");

    static long total(int status, String header, long offset, long length) {
        if (status == 200) return length;
        Matcher range = RANGE.matcher(header == null ? "" : header);
        if (status != 206 || offset <= 0 || !range.matches()) throw new IllegalArgumentException();
        long start = Long.parseLong(range.group(1));
        long end = Long.parseLong(range.group(2));
        long total = Long.parseLong(range.group(3));
        if (start != offset || end < start || end != total - 1 || (length >= 0 && length != total - offset)) {
            throw new IllegalArgumentException();
        }
        return total;
    }
}
