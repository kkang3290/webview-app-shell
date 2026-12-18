package org.appshell.kit.location;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.List;

@CapacitorPlugin(name = "ShellLocation", permissions = {
    @Permission(alias = "location", strings = {
        Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION
    })
})
public class ShellLocationPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Request active;

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void getCurrentPosition(PluginCall call) {
        int ms = call.getInt("timeoutMs", 15000);
        if (ms < 1000 || ms > 60000) { call.reject("定位时限无效", "INVALID_ARGUMENT"); return; }
        main.post(() -> {
            if (active != null) { call.reject("正在定位", "BUSY"); return; }
            active = new Request(call, ms);
            boolean highAccuracy = call.getBoolean("enableHighAccuracy", false);
            boolean hasPermission = granted(Manifest.permission.ACCESS_COARSE_LOCATION)
                && (!highAccuracy || granted(Manifest.permission.ACCESS_FINE_LOCATION));
            if (hasPermission) authorized(call);
            else requestPermissionForAlias("location", call, "authorized");
        });
    }

    @PermissionCallback
    private void authorized(PluginCall call) {
        if (active == null || active.call != call) return;
        if (!granted(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            active.fail("未允许定位", "PERMISSION_DENIED");
            return;
        }
        active.start(call.getBoolean("enableHighAccuracy", false) && granted(Manifest.permission.ACCESS_FINE_LOCATION));
    }

    private final class Request implements LocationListener {
        final PluginCall call;
        final int timeoutMs;
        final Runnable timeout = () -> fail("定位超时", "TIMEOUT");
        final LocationManager manager = getContext().getSystemService(LocationManager.class);

        Request(PluginCall call, int timeoutMs) {
            this.call = call;
            this.timeoutMs = timeoutMs;
        }

        @SuppressLint("MissingPermission")
        void start(boolean precise) {
            if (manager == null) { fail("定位服务不可用", "UNAVAILABLE"); return; }
            main.postDelayed(timeout, timeoutMs);
            try {
                List<String> enabled = manager.getProviders(true);
                String provider;
                if (precise && enabled.contains(LocationManager.GPS_PROVIDER)) provider = LocationManager.GPS_PROVIDER;
                else if (Build.VERSION.SDK_INT >= 31 && enabled.contains(LocationManager.FUSED_PROVIDER)) provider = LocationManager.FUSED_PROVIDER;
                else if (enabled.contains(LocationManager.NETWORK_PROVIDER)) provider = LocationManager.NETWORK_PROVIDER;
                else if (enabled.contains(LocationManager.GPS_PROVIDER)) provider = LocationManager.GPS_PROVIDER;
                else { fail("设备未开启定位", "UNAVAILABLE"); return; }
                manager.requestLocationUpdates(provider, 0L, 0f, this, Looper.getMainLooper());
            } catch (SecurityException e) {
                fail("未允许定位", "PERMISSION_DENIED");
            } catch (RuntimeException e) {
                fail("定位服务不可用", "UNAVAILABLE");
            }
        }

        boolean finish() {
            if (active != this) return false;
            active = null;
            main.removeCallbacks(timeout);
            if (manager != null) {
                try { manager.removeUpdates(this); }
                catch (SecurityException ignored) { /* 用户已撤回权限 */ }
            }
            return true;
        }

        void fail(String message, String code) {
            if (finish()) call.reject(message, code);
        }

        @Override public void onLocationChanged(Location point) {
            if (!point.hasAccuracy() || !finish()) return;
            call.resolve(new JSObject().put("latitude", point.getLatitude()).put("longitude", point.getLongitude())
                .put("accuracy", (double) point.getAccuracy()).put("timestamp", point.getTime()));
        }

        @Override public void onProviderDisabled(String provider) { fail("定位已关闭", "UNAVAILABLE"); }
        @Override public void onProviderEnabled(String provider) {}
        @Override public void onStatusChanged(String provider, int state, Bundle extras) {}
    }

    @Override protected void handleOnDestroy() {
        if (active != null) active.fail("已取消定位", "CANCELLED");
    }
}
