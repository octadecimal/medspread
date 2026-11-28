package com.octadecimal.medspread;

import android.content.Context;
import android.util.Log;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "NotificationSupport")
public class NotificationSupport extends Plugin {
    private static boolean revocationAttempted;

    static void disableForDevelopment(Context context) {
        NotificationManagerCompat.from(context).cancelAll();
        if (revocationAttempted || !BuildConfig.PUSH_CONFIGURED || FirebaseApp.getApps(context).isEmpty()) return;

        // The SDK deletes only a cached token and leaves it available for retry if revocation fails.
        revocationAttempted = true;
        FirebaseMessaging messaging = FirebaseMessaging.getInstance();
        messaging.setAutoInitEnabled(false);
        messaging.deleteToken().addOnFailureListener(error ->
            Log.w("Medspread", "Could not revoke the previous push registration. Will retry on the next app start."));
    }

    @PluginMethod
    public void check(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", BuildConfig.PUSH_CONFIGURED && getBridge().getPlugin("DevelopmentServer") == null);
        result.put("enabled", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(result);
    }
}
