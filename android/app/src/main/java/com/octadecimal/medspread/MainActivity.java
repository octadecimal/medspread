package com.octadecimal.medspread;

import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapConfig;
import java.io.IOException;
import org.json.JSONException;

public class MainActivity extends BridgeActivity {

    @Override
    protected void load() {
        if (BuildConfig.DEBUG) {
            config = CapConfig.loadDefault(this);
            if (DevelopmentServer.isSwitchable(config)) {
                registerPlugin(DevelopmentServer.class);
                if (!DevelopmentServer.cloudSelected(this)) {
                    NotificationSupport.revokeForSwitch(this, false).addOnFailureListener(error ->
                        Log.w("Medspread", "Could not revoke the previous push registration."));
                    try {
                        config = DevelopmentServer.localConfig(this);
                    } catch (IOException | JSONException error) {
                        Log.e("Medspread", "Could not configure the USB development server.", error);
                    }
                }
            }
        }
        registerPlugin(NotificationSupport.class);
        super.load();

        Uri origin = Uri.parse(bridge.getLocalUrl());
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                if (!request.isForMainFrame() && origin.getScheme().equals(url.getScheme()) &&
                    origin.getAuthority().equals(url.getAuthority()) &&
                    path != null && (path.equals("/api") || path.startsWith("/api/"))) {
                    // WebView keeps the request body, session cookies, and streaming response.
                    return null;
                }
                return super.shouldInterceptRequest(view, request);
            }
        });
    }
}
