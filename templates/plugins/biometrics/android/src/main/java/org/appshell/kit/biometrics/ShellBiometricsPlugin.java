package org.appshell.kit.biometrics;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ShellBiometrics")
public class ShellBiometricsPlugin extends Plugin {
    private static final int POLICY = BiometricManager.Authenticators.BIOMETRIC_STRONG;
    private BiometricPrompt current;

    private boolean available() {
        return BiometricManager.from(getContext()).canAuthenticate(POLICY) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        call.resolve(new JSObject().put("available", available()));
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String reason = call.getString("reason");
        if (reason == null || reason.trim().isEmpty() || reason.length() > 128) {
            call.reject("请提供验证原因", "INVALID_ARGUMENT");
            return;
        }
        FragmentActivity host = getActivity();
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            call.reject("生物识别不可用", "UNAVAILABLE");
            return;
        }
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) {
                call.reject("生物识别不可用", "UNAVAILABLE");
                return;
            }
            if (current != null) { call.reject("已有验证进行中", "BUSY"); return; }
            if (!available()) { call.reject("生物识别不可用", "UNAVAILABLE"); return; }
            BiometricPrompt.AuthenticationCallback callback = new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    current = null;
                    call.resolve(new JSObject().put("verified", true));
                }

                @Override public void onAuthenticationError(int code, CharSequence message) {
                    current = null;
                    String error = switch (code) {
                        case BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_USER_CANCELED,
                             BiometricPrompt.ERROR_CANCELED -> "CANCELLED";
                        case BiometricPrompt.ERROR_NO_BIOMETRICS, BiometricPrompt.ERROR_HW_UNAVAILABLE,
                             BiometricPrompt.ERROR_HW_NOT_PRESENT, BiometricPrompt.ERROR_LOCKOUT,
                             BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "UNAVAILABLE";
                        default -> "AUTH_FAILED";
                    };
                    call.reject(message.toString(), error);
                }
            };
            try {
                current = new BiometricPrompt(host, ContextCompat.getMainExecutor(getContext()), callback);
                current.authenticate(new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(reason).setAllowedAuthenticators(POLICY).setNegativeButtonText("取消").build());
            } catch (RuntimeException e) {
                current = null;
                call.reject("生物识别不可用", "UNAVAILABLE", e);
            }
        });
    }

    @Override protected void handleOnDestroy() {
        if (current != null) current.cancelAuthentication();
    }
}
