package com.taskloot.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ConsoleMessage;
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
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * 内置浏览器（界面参考 Via）：
 *  - 底部工具栏：后退 / 地址搜索框 / 主页 / 菜单
 *  - 地址框既可输入网址也可输入关键词（关键词走抖音站内搜索）
 *  - 滚动时自动隐藏工具栏，回滑或回到顶部再显示
 *  - 额度读写走 JsBridge（TaskLootAndroid.getCredits / consumeCredit）
 */
public class DouyinActivity extends Activity {

    private static final String START_URL = "https://www.douyin.com/?recommend=1&from_nav=1";

    /**
     * 桌面版 UA。抖音 PC 站的网页播放器是最完整的一版（Firefox 能看，多半也是因为它拿到的接近桌面页）。
     * 默认手机 UA：加载 www（m.douyin.com 实测 404）；菜单里可以切到桌面 UA。
     */
    private static final String DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + "Chrome/131.0.0.0 Safari/537.36";

    private static final String MOBILE_UA =
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + "Chrome/131.0.0.0 Mobile Safari/537.36";

    private static final String[] ALLOWED_HOST_SUFFIXES = {
            "douyin.com",
            "iesdouyin.com",
            "douyinpic.com",
            "douyinstatic.com",
            "douyincdn.com",
            "byteimg.com",
            "amemv.com",
    };

    private FrameLayout root;
    private LinearLayout column;
    private WebView webView;
    private LinearLayout bottomBar;
    private EditText urlInput;
    private ProgressBar progressBar;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private String lockScript;
    private volatile String currentUrl = START_URL;
    private final StringBuilder logBuf = new StringBuilder();
    private boolean desktopMode = false;
    private volatile String mediaReport = "-";
    private boolean mediaWarned = false;
    private int lastScrollY = 0;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            setupBrowser();
        } catch (Throwable t) {
            android.util.Log.e("TaskLoot", "DouyinActivity init failed", t);
            StringBuilder sb = new StringBuilder(String.valueOf(t));
            StackTraceElement[] st = t.getStackTrace();
            for (int i = 0; i < Math.min(12, st.length); i++) {
                sb.append("\n").append(st[i].toString());
            }
            new AlertDialog.Builder(this)
                    .setTitle("内置浏览器启动失败")
                    .setMessage(sb.toString())
                    .setPositiveButton("返回", (d, w) -> finish())
                    .setOnCancelListener(d -> finish())
                    .show();
        }
    }

    private void setupBrowser() {
        getWindow().setBackgroundDrawableResource(android.R.color.black);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);

        // 竖排：网页 / 进度条 / 工具栏。工具栏占独立高度，不再浮在网页上挡内容
        column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        root.addView(column, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF000000);
        column.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setVisibility(View.GONE);
        column.addView(progressBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));

        bottomBar = buildBottomBar();
        column.addView(bottomBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(56)));

        setContentView(root);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        // 桌面版页面必须能双指缩放，否则 980px 的 PC 布局在手机上没法看
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setUserAgentString(currentUa());

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new LockBridge(), "TaskLootAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                currentUrl = url;
                log("打开: " + url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    if (isAllowedHost(uri.getHost())) {
                        currentUrl = uri.toString();
                        return false;
                    }
                    log("拦截外链: " + uri);
                    return true;
                }
                log("拦截深链: " + uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                currentUrl = url;
                log("加载完成: " + url);
                if (!urlInput.hasFocus()) urlInput.setText(url);
                injectLock(view);
                detectLayout(view);
                probeMedia(view);
                try {
                    view.postDelayed(() -> {
                        if (webView != null) {
                            detectLayout(view);
                            probeMedia(view);
                        }
                    }, 4000);
                } catch (Exception ignored) {
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                String msg = cm.message();
                if (msg != null && msg.startsWith("%c")) return true; // 抖音页面刷屏的调试日志
                if (msg != null && msg.length() > 160) msg = msg.substring(0, 160) + "…";
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    log("JS错误: " + msg + " @" + cm.lineNumber());
                } else if (msg != null && msg.contains("error")) {
                    log("JS: " + msg + " @" + cm.lineNumber());
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                bottomBar.setVisibility(View.GONE);
                progressBar.setVisibility(View.GONE);
                webView.setVisibility(View.GONE);
                root.addView(customView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }

            @Override
            public void onHideCustomView() {
                hideCustomViewInternal();
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture,
                                          Message resultMsg) {
                WebView temp = new WebView(DouyinActivity.this);
                temp.getSettings().setJavaScriptEnabled(true);
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        String url = req.getUrl().toString();
                        v.destroy();
                        if (isAllowedHost(req.getUrl().getHost())) {
                            webView.loadUrl(url);
                        }
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(temp);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(DouyinActivity.this)
                        .setMessage(message)
                        .setPositiveButton("好", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.confirm())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(DouyinActivity.this)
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
                final EditText input = new EditText(DouyinActivity.this);
                input.setSingleLine(true);
                if (defaultValue != null) input.setText(defaultValue);
                int pad = dp(16);
                FrameLayout box = new FrameLayout(DouyinActivity.this);
                box.setPadding(pad, pad / 2, pad, 0);
                box.addView(input, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                new AlertDialog.Builder(DouyinActivity.this)
                        .setTitle(message)
                        .setView(box)
                        .setPositiveButton("确定", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        urlInput.setText(START_URL);
        webView.loadUrl(START_URL);
    }

    // ---------- Via 风格底部工具栏 ----------

    private LinearLayout buildBottomBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int pad = dp(8);
        bar.setPadding(pad, pad, pad, pad + dp(6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFF14161E);
        bar.setBackground(bg);

        TextView back = buildToolButton("‹");
        back.setOnClickListener(v -> {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
            } else {
                finish();
            }
        });
        back.setOnLongClickListener(v -> {
            Toast.makeText(this, "退出 TaskLoot", Toast.LENGTH_SHORT).show();
            finish();
            return true;
        });
        bar.addView(back);

        urlInput = new EditText(this);
        urlInput.setSingleLine(true);
        urlInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        urlInput.setTextColor(0xFFF2F4F8);
        urlInput.setHintTextColor(0xFF8B93A7);
        urlInput.setHint("搜索或输入网址");
        urlInput.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlInput.setBackgroundColor(0x00000000);
        urlInput.setPadding(dp(10), 0, dp(4), 0);
        urlInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                submitAddress();
                return true;
            }
            return false;
        });
        urlInput.setOnFocusChangeListener((v, hasFocus) -> {
            if (hasFocus) {
                urlInput.selectAll();
                showBottomBar(true);
            }
        });
        urlInput.setOnLongClickListener(v -> {
            copyToClipboard("taskloot-url", urlInput.getText().toString());
            Toast.makeText(this, "链接已复制", Toast.LENGTH_SHORT).show();
            return true;
        });
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        urlLp.setMargins(dp(6), 0, dp(2), 0);
        bar.addView(urlInput, urlLp);

        TextView go = buildToolButton("→");
        go.setOnClickListener(v -> submitAddress());
        bar.addView(go);

        TextView home = buildToolButton("⌂");
        home.setOnClickListener(v -> {
            webView.loadUrl(START_URL);
        });
        home.setOnLongClickListener(v -> {
            toggleDesktopMode();
            return true;
        });
        bar.addView(home);

        TextView menu = buildToolButton("≡");
        menu.setOnClickListener(v -> showMenu());
        menu.setOnLongClickListener(v -> {
            showDiagnostics();
            return true;
        });
        bar.addView(menu);

        return bar;
    }

    private TextView buildToolButton(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(0xFFE9EDF6);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(10), dp(4), dp(10), dp(4));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0x33FFFFFF);
        bg.setCornerRadius(dp(14));
        tv.setBackground(bg);
        tv.setClickable(true);
        tv.setLongClickable(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(dp(3), 0, dp(3), 0);
        tv.setLayoutParams(lp);
        return tv;
    }

    /** 输入网址或关键词：像 Via 一样一个框搞定；关键词走抖音站内搜索。 */
    private void submitAddress() {
        String raw = urlInput.getText().toString().trim();
        hideKeyboard();
        if (raw.isEmpty()) {
            webView.loadUrl(START_URL);
            return;
        }
        String lower = raw.toLowerCase(Locale.ROOT);
        boolean looksLikeUrl = lower.startsWith("http://") || lower.startsWith("https://")
                || lower.startsWith("douyin.com") || lower.startsWith("m.douyin.com")
                || lower.startsWith("www.douyin.com") || lower.startsWith("v.douyin.com")
                || lower.contains(".douyin.com/");
        String url;
        if (looksLikeUrl) {
            url = raw;
            if (!url.startsWith("http://") && !url.startsWith("https://")) {
                url = "https://" + url;
            }
        } else {
            // 关键词 → 抖音站内搜索
            url = "https://www.douyin.com/search/" + Uri.encode(raw) + "?type=general";
        }
        Uri parsed = Uri.parse(url);
        if (!isAllowedHost(parsed.getHost())) {
            Toast.makeText(this, "仅支持抖音相关站点", Toast.LENGTH_SHORT).show();
            return;
        }
        webView.loadUrl(url);
    }

    private void showMenu() {
        String[] items = {
                desktopMode ? "切换为手机版（当前：桌面版）" : "切换为桌面版（当前：手机版）",
                "抖音首页 (www.douyin.com)",
                "重新加载",
                "复制当前链接",
                "用系统浏览器打开（Via / Firefox）",
                "清除抖音网页数据（登录态）",
                "网页诊断",
                "退出 TaskLoot",
        };
        new AlertDialog.Builder(this)
                .setTitle("菜单")
                .setItems(items, (d, which) -> {
                    switch (which) {
                        case 0:
                            toggleDesktopMode();
                            break;
                        case 1:
                            webView.loadUrl(START_URL);
                            break;
                        case 2:
                            webView.reload();
                            break;
                        case 3:
                            copyToClipboard("taskloot-url", currentUrl);
                            Toast.makeText(this, "链接已复制", Toast.LENGTH_SHORT).show();
                            break;
                        case 4:
                            openExternally(currentUrl);
                            break;
                        case 5:
                            clearSiteData();
                            break;
                        case 6:
                            showDiagnostics();
                            break;
                        default:
                            finish();
                            break;
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private String currentUa() {
        return desktopMode ? DESKTOP_UA : MOBILE_UA;
    }

    private void toggleDesktopMode() {
        desktopMode = !desktopMode;
        if (webView != null) {
            webView.getSettings().setUserAgentString(currentUa());
            // UA 变了必须重新请求，否则还是旧页面
            webView.reload();
        }
        Toast.makeText(this, desktopMode ? "已切换桌面版" : "已切换手机版", Toast.LENGTH_SHORT).show();
    }

    private void openExternally(String url) {
        try {
            android.content.Intent i = new android.content.Intent(
                    android.content.Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            Toast.makeText(this, "已交给系统浏览器", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "没有可用的浏览器", Toast.LENGTH_SHORT).show();
        }
    }

    private void clearSiteData() {
        try {
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
        try {
            webView.clearCache(true);
            webView.clearHistory();
            webView.clearFormData();
        } catch (Exception ignored) {
        }
        Toast.makeText(this, "已清除网页数据（需要重新登录）", Toast.LENGTH_SHORT).show();
    }

    private boolean copyToClipboard(String label, String text) {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) return false;
            cm.setPrimaryClip(ClipData.newPlainText(label, text));
            return true;
        } catch (Throwable t) {
            log("复制失败: " + t);
            return false;
        }
    }

    private void hideKeyboard() {
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(urlInput.getWindowToken(), 0);
            urlInput.clearFocus();
        } catch (Exception ignored) {
        }
    }

    /** Via 式沉浸：下滑收起工具栏（连同它占的高度一起收回），回滑或回到顶部再显示。 */
    private void showBottomBar(boolean show) {
        if (bottomBar == null) return;
        bottomBar.animate().cancel();
        if (show) {
            bottomBar.setVisibility(View.VISIBLE);
            bottomBar.animate().alpha(1f).setDuration(150).start();
        } else {
            bottomBar.animate().alpha(0f).setDuration(150)
                    .withEndAction(() -> {
                        if (bottomBar != null) bottomBar.setVisibility(View.GONE);
                    })
                    .start();
        }
    }

    private void detectLayout(WebView view) {
        try {
            view.evaluateJavascript(
                    "(function(){try{return document.title+'||'+location.hostname;}catch(e){return '';}})()",
                    value -> {
                        if (value == null) return;
                        String raw = value.replace("\"", "");
                        int sep = raw.indexOf("||");
                        String title = sep > 0 ? raw.substring(0, sep) : raw;
                        String host = sep > 0 ? raw.substring(sep + 2) : "";
                        log("页面标题: " + title + " @ " + host);
                    });
        } catch (Exception e) {
            log("检测页面失败: " + e.getMessage());
        }
    }

    /** 检查这台机器的 WebView 到底能不能解码抖音的 H.264/H.265，并把结果存进诊断里。 */
    private void probeMedia(WebView view) {
        final String js =
                "(function(){try{"
                        + "var v=document.createElement('video');"
                        + "var ms=window.MediaSource;"
                        + "function s(t){try{return ms&&ms.isTypeSupported?ms.isTypeSupported(t):null;}catch(e){return false;}}"
                        + "var r={"
                        + "canAvc:v.canPlayType('video/mp4; codecs=\"avc1.42E01E\"'),"
                        + "canHevc:v.canPlayType('video/mp4; codecs=\"hvc1.1.6.L93.B0\"'),"
                        + "mseAvc:s('video/mp4; codecs=\"avc1.42E01E\"'),"
                        + "mseHevc:s('video/mp4; codecs=\"hvc1.1.6.L93.B0\"'),"
                        + "mse:!!ms,"
                        + "videos:document.querySelectorAll('video').length"
                        + "};"
                        + "var vs=document.querySelectorAll('video');"
                        + "if(vs.length){var x=vs[0];r.rs=x.readyState;r.err=x.error?x.error.code:0;r.paused=x.paused;}"
                        + "return JSON.stringify(r);"
                        + "}catch(e){return 'e:'+e.message;}})()";
        try {
            view.evaluateJavascript(js, value -> {
                mediaReport = value == null ? "null" : value.replace("\\\"", "\"");
                log("媒体能力: " + mediaReport);
                if (!mediaWarned && mediaReport.contains("\"mseAvc\":false")) {
                    mediaWarned = true;
                    Toast.makeText(this,
                            "本机 WebView 不支持 H.264 视频解码，抖音视频可能放不出来；可用菜单「用系统浏览器打开」",
                            Toast.LENGTH_LONG).show();
                }
            });
        } catch (Exception e) {
            log("媒体检测失败: " + e.getMessage());
        }
    }

    private void log(String msg) {
        synchronized (logBuf) {
            logBuf.append(msg).append('\n');
            if (logBuf.length() > 4000) logBuf.delete(0, logBuf.length() - 4000);
        }
        // 同步打到 logcat，方便 Termux 里直接 logcat -s TaskLoot 抓取
        android.util.Log.i("TaskLoot", msg);
    }

    private void showDiagnostics() {
        final String url = webView == null ? "-" : String.valueOf(webView.getUrl());
        String pageTitle = null;
        if (webView != null) {
            try {
                pageTitle = webView.getTitle();
            } catch (Exception ignored) {
            }
        }
        String realUa;
        try {
            realUa = WebSettings.getDefaultUserAgent(this);
        } catch (Exception e) {
            realUa = "-";
        }
        final String body;
        synchronized (logBuf) {
            String tmp = logBuf.toString();
            if (tmp.length() > 2200) tmp = tmp.substring(tmp.length() - 2200);
            body = tmp;
        }
        String head = "URL: " + url
                + "\n标题: " + (pageTitle == null ? "-" : pageTitle)
                + "\n模式: " + (desktopMode ? "桌面版" : "手机版")
                + "\nWebView 内核: " + realUa
                + "\n媒体能力: " + mediaReport;
        final String full = head + "\n\n" + (body.isEmpty() ? "(无日志)" : body);

        // 自定义视图：文本可长按选中，按钮单独放底部（避免 setMessage+setItems 在部分机型上不显示列表）
        TextView tv = new TextView(this);
        tv.setText(full);
        tv.setTextIsSelectable(true);
        tv.setTypeface(android.graphics.Typeface.MONOSPACE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        tv.setTextColor(0xFFE9EDF6);
        int pad = dp(14);
        tv.setPadding(pad, dp(6), pad, dp(6));

        android.widget.ScrollView sv = new android.widget.ScrollView(this);
        sv.setFillViewport(true);
        sv.addView(tv, new android.widget.FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        new AlertDialog.Builder(this)
                .setTitle("网页诊断")
                .setView(sv)
                .setPositiveButton("复制", (d, w) -> {
                    boolean ok = copyToClipboard("taskloot-log", full);
                    Toast.makeText(this,
                            ok ? "诊断日志已复制，去粘贴发给开发者" : "复制失败，请长按文本手动复制",
                            Toast.LENGTH_SHORT).show();
                })
                .setNeutralButton("重新加载", (d, w) -> {
                    if (webView != null) webView.reload();
                })
                .setNegativeButton("关闭", null)
                .show();
    }

    private void hideCustomViewInternal() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        webView.setVisibility(View.VISIBLE);
        bottomBar.setVisibility(View.VISIBLE);
        if (customViewCallback != null) {
            try {
                customViewCallback.onCustomViewHidden();
            } catch (Exception ignored) {
            }
            customViewCallback = null;
        }
    }

    private void injectLock(WebView view) {
        if (lockScript == null) {
            lockScript = readAsset("www/douyin-lock.js");
        }
        if (lockScript != null && !lockScript.isEmpty()) {
            view.evaluateJavascript(lockScript, null);
        }
    }

    private String readAsset(String path) {
        try (InputStream is = getAssets().open(path)) {
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean isAllowedHost(String host) {
        if (host == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        for (String suffix : ALLOWED_HOST_SUFFIXES) {
            if (host.equals(suffix) || host.endsWith("." + suffix)) return true;
        }
        return false;
    }

    private static boolean isDouyinUrl(String url) {
        if (url == null) return false;
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!"https".equals(scheme) && !"http".equals(scheme)) return false;
            return isAllowedHost(uri.getHost());
        } catch (Exception e) {
            return false;
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            hideCustomViewInternal();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        hideCustomViewInternal();
        if (webView != null) {
            try {
                webView.loadUrl("about:blank");
            } catch (Exception ignored) {
            }
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** 暴露给 douyin-lock.js 的接口（额度 + 滚动上报）。 */
    private final class LockBridge {
        @JavascriptInterface
        public int getCredits() {
            return StateStore.get(DouyinActivity.this).getCredits();
        }

        @JavascriptInterface
        public int consumeCredit() {
            if (!isDouyinUrl(currentUrl)) return -1;
            return StateStore.get(DouyinActivity.this).consumeCredit();
        }

        @JavascriptInterface
        public void exitBrowser() {
            runOnUiThread(DouyinActivity.this::finish);
        }

        @JavascriptInterface
        public String probe() {
            // 同步返回，绝不阻塞 UI 线程（旧实现会 sleep，容易卡死）
            String c;
            try {
                c = String.valueOf(StateStore.get(DouyinActivity.this).getCredits());
            } catch (Throwable t) {
                c = "e";
            }
            return "url=" + currentUrl + "|credits=" + c + "|media=" + mediaReport;
        }

        @JavascriptInterface
        public void reportMedia(String json) {
            if (json != null) mediaReport = json;
        }

        @JavascriptInterface
        public void reportScroll(int y) {
            int delta = y - lastScrollY;
            lastScrollY = y;
            if (y < 80) {
                runOnUiThread(() -> showBottomBar(true));
            } else if (delta > 12) {
                runOnUiThread(() -> showBottomBar(false));
            } else if (delta < -12) {
                runOnUiThread(() -> showBottomBar(true));
            }
        }
    }
}
