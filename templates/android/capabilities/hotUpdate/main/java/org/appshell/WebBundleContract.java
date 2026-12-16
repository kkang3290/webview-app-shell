package org.appshell;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

final class WebBundleContract {
    static final String MANIFEST_FILE = "appshell-build.json";
    private WebBundleContract() {}

    static void validatePublishedBundle(File directory, String version) throws IOException {
        validate(directory, AppShellConfig.APPLICATION_ID, AppShellConfig.ENVIRONMENT, version, AppShellConfig.SHELL_VERSION);
    }

    static void validate(File directory, String appId, String environment, String version, String shell) throws IOException {
        if (!new File(directory, "index.html").isFile()) throw new IOException("Web Bundle 缺少 index.html");
        StringBuilder data = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                new FileInputStream(new File(directory, MANIFEST_FILE)), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) data.append(line).append('\n');
        }
        try {
            JSONObject manifest = new JSONObject(data.toString());
            if (!Integer.valueOf(1).equals(manifest.opt("schemaVersion")) || !Boolean.FALSE.equals(manifest.opt("sourceDirty"))
                || !manifest.optString("sourceCommit", "").matches("[0-9a-fA-F]{40}")
                || !appId.equals(manifest.opt("appId")) || !environment.equals(manifest.opt("environment"))
                || !"android".equals(manifest.opt("platform")) || !AutoUpdate.isVersion(version)
                || !version.equals(manifest.opt("webVersion")) || !AutoUpdate.compatible(manifest, shell)) {
                throw new IOException("Web Bundle 清单、来源或版本范围不符");
            }
        } catch (JSONException error) { throw new IOException("Web Bundle 清单无法解析", error); }
    }
}
