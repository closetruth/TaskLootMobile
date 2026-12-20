package com.taskloot.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;

public class MainActivity extends Activity {

    private static final String HOME_URL = "http://127.0.0.1:" + LocalServer.PORT + "/";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0D0F14);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);
        ws.setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new AppBridge(), "TaskLootAndroid");
        BridgeService.setTickListener(json -> {
            if (webView != null) {
                webView.post(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__tasklootTick && window.__tasklootTick(" + json + ")", null);
                    }
                });
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.post(() -> view.evaluateJavascript(
                        "window.__tasklootOnForeground && window.__tasklootOnForeground()", null));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    String host = uri.getHost();
                    if ("127.0.0.1".equals(host) || "localhost".equals(host)) {
                        return false;
                    }
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("好", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.confirm())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message,
                                      String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                if (defaultValue != null) input.setText(defaultValue);
                input.setSelection(input.getText().length());
                float density = getResources().getDisplayMetrics().density;
                int pad = (int) (16 * density);
                FrameLayout box = new FrameLayout(MainActivity.this);
                box.setPadding(pad, pad / 2, pad, 0);
                box.addView(input, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message)
                        .setView(box)
                        .setPositiveButton("确定", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0D0F14);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 100);
            }
        }

        // 启动前台服务（桥接常驻）
        Intent svc = new Intent(this, BridgeService.class);
        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }

        // 启动本地 HTTP 服务后再加载界面（避免端口还没监听时白屏）
        new Thread(() -> {
            try {
                LocalServer.start(getApplicationContext());
            } catch (Exception ignored) {
            }
            runOnUiThread(() -> webView.loadUrl(HOME_URL));
        }, "taskloot-boot").start();
    }

    private final class AppBridge {
        @JavascriptInterface
        public void setUiForeground(final boolean visible) {
            BridgeService.setUiForeground(visible);
        }

        @JavascriptInterface
        public void openBrowser() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(MainActivity.this, DouyinActivity.class));
                } catch (Exception e) {
                    android.widget.Toast.makeText(MainActivity.this,
                            "无法打开内置浏览器：" + e.getMessage(),
                            android.widget.Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        BridgeService.setUiForeground(true);
        if (webView != null) {
            webView.post(() -> webView.evaluateJavascript(
                    "window.__tasklootOnForeground && window.__tasklootOnForeground()", null));
        }
    }

    @Override
    protected void onPause() {
        BridgeService.setUiForeground(false);
        if (webView != null) {
            webView.post(() -> webView.evaluateJavascript(
                    "window.__tasklootOnBackground && window.__tasklootOnBackground()", null));
        }
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        BridgeService.setTickListener(null);
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
