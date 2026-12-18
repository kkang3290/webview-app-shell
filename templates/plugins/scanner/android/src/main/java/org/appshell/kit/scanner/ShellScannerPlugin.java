package org.appshell.kit.scanner;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;

@CapacitorPlugin(name = "ShellScanner", permissions = {
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
})
public class ShellScannerPlugin extends Plugin {
    private boolean busy;

    @PluginMethod
    public void scan(PluginCall call) {
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("无法打开扫码界面", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("无法打开扫码界面", "UNAVAILABLE");
                return;
            }
            if (busy) { call.reject("扫码进行中", "BUSY"); return; }
            busy = true;
            if (getPermissionState("camera") == PermissionState.GRANTED) authorized(call);
            else requestPermissionForAlias("camera", call, "authorized");
        });
    }

    @PermissionCallback
    private void authorized(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            busy = false;
            call.reject("未允许使用相机", "PERMISSION_DENIED");
            return;
        }
        Activity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            busy = false;
            call.reject("无法打开扫码界面", "UNAVAILABLE");
            return;
        }
        try {
            Intent intent = new ScanOptions()
                .setDesiredBarcodeFormats("QR_CODE", "CODE_39", "CODE_128", "EAN_8", "EAN_13",
                    "UPC_E", "AZTEC", "DATA_MATRIX", "PDF_417")
                .setBeepEnabled(false).setOrientationLocked(false).setPrompt("请将条码或二维码对准取景框")
                .createScanIntent(getContext());
            startActivityForResult(call, intent, "scanned");
        } catch (RuntimeException e) {
            busy = false;
            call.reject("无法打开扫码界面", "UNAVAILABLE", e);
        }
    }

    @ActivityCallback
    private void scanned(PluginCall call, ActivityResult result) {
        busy = false;
        if (call == null) return;
        ScanIntentResult code = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        if (code == null || code.getContents() == null) { call.reject("已取消扫码", "CANCELLED"); return; }
        call.resolve(new JSObject().put("text", code.getContents()).put("format", code.getFormatName()));
    }
}
