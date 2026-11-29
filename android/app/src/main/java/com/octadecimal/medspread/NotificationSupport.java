package com.octadecimal.medspread;

import android.content.Context;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "NotificationSupport")
public class NotificationSupport extends Plugin {
    private static Task<Void> revoking;

    static synchronized Task<Void> revokeForSwitch(Context context, boolean retry) {
        NotificationManagerCompat.from(context).cancelAll();
        if (!BuildConfig.PUSH_CONFIGURED || FirebaseApp.getApps(context).isEmpty()) return Tasks.forResult(null);
        if (revoking == null || (revoking.isComplete() && (retry || !revoking.isSuccessful()))) {
            FirebaseMessaging messaging = FirebaseMessaging.getInstance();
            messaging.setAutoInitEnabled(false);
            revoking = messaging.deleteToken();
        }
        return revoking;
    }

    @PluginMethod
    public void check(PluginCall call) {
        JSObject result = new JSObject();
        boolean localSwitcher = getBridge().getPlugin("DevelopmentServer") != null
            && !"https".equals(getBridge().getConfig().getAndroidScheme());
        result.put("available", BuildConfig.PUSH_CONFIGURED && !localSwitcher);
        result.put("enabled", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(result);
    }
}
