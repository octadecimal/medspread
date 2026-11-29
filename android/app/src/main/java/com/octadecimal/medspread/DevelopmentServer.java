package com.octadecimal.medspread;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.appcompat.app.AlertDialog;
import com.getcapacitor.CapConfig;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "DevelopmentServer")
public class DevelopmentServer extends Plugin {
    private static final String CONFIG_FILE = "capacitor.config.json";
    private static final String CLOUD_SELECTED = "cloudSelected";

    static boolean isSwitchable(CapConfig bundled) {
        return BuildConfig.DEBUG && bundled.getServerUrl() == null &&
            "https".equals(bundled.getAndroidScheme()) && !"localhost".equals(bundled.getHostname());
    }

    static boolean cloudSelected(Context context) {
        return preferences(context).getBoolean(CLOUD_SELECTED, true);
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("developmentServer", Context.MODE_PRIVATE);
    }

    static CapConfig localConfig(Context context) throws IOException, JSONException {
        StringBuilder contents = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
            context.getAssets().open(CONFIG_FILE), StandardCharsets.UTF_8))) {
            for (String line; (line = reader.readLine()) != null;) contents.append(line);
        }
        JSONObject local = new JSONObject(contents.toString());
        // Non-rooted Android devices need an unprivileged port for adb reverse.
        local.getJSONObject("server").put("hostname", "localhost:18080").put("androidScheme", "http");
        File cache = context.getCacheDir();
        File file = new File(cache, CONFIG_FILE);
        try {
            try (FileOutputStream output = new FileOutputStream(file)) {
                output.write(local.toString().getBytes(StandardCharsets.UTF_8));
            }
            return CapConfig.loadFromFile(context, cache.getAbsolutePath());
        } finally {
            file.delete();
        }
    }

    @PluginMethod
    public void choose(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (getActivity().isFinishing() || getActivity().isDestroyed()) {
                call.reject("The activity is closing.");
                return;
            }
            boolean cloud = "https".equals(getBridge().getConfig().getAndroidScheme());
            new AlertDialog.Builder(getActivity())
                .setTitle("Development server")
                .setSingleChoiceItems(new String[] { "Local (USB)", "Cloud" }, cloud ? 1 : 0, (dialog, choice) -> {
                    boolean useCloud = choice == 1;
                    dialog.dismiss();
                    if (useCloud == cloud) {
                        call.resolve();
                        return;
                    }
                    // The same installation must never receive pushes from both servers.
                    NotificationSupport.revokeForSwitch(getContext(), cloud)
                        .addOnSuccessListener(unused -> {
                            preferences(getContext()).edit().putBoolean(CLOUD_SELECTED, useCloud).apply();
                            call.resolve();
                            getActivity().recreate();
                        })
                        .addOnFailureListener(error -> call.reject("Could not revoke the previous push registration.", error));
                })
                .setNegativeButton(android.R.string.cancel, (dialog, choice) -> call.resolve())
                .setOnCancelListener(dialog -> call.resolve())
                .show();
        });
    }
}
