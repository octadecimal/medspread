package com.octadecimal.medspread;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    @Override
    protected void load() {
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
