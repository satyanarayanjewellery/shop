package io.github.satyanarayanjewellery.pricedesk;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Dependency-free Android wrapper for the Satyanarayan Jewellers Price Desk.
 *
 * <p>Design notes for F-Droid review (see docs/FDROID.md):
 * <ul>
 *   <li>The customer PWA shell is <b>bundled inside the APK</b> (assets/www,
 *       copied at build time by the syncWebAssets Gradle task) and served from
 *       a local https origin via request interception. The app therefore works
 *       fully offline on first launch — it is not a live-site bookmark.</li>
 *   <li>Freshness mirrors sw.js: the shop profile and catalogue JSON are
 *       <b>network-first</b> against GitHub Pages, falling back to the bundled
 *       copy when offline, so counter updates appear without an app update.</li>
 *   <li>Native behaviour a browser tab cannot offer: tel:/mailto:/WhatsApp and
 *       maps links open their native apps, downloads go to the Downloads
 *       folder, video gets real fullscreen, and the private Admin Desk path is
 *       blocked so this customer build can never reach it.</li>
 *   <li>No AndroidX, no Google Play services, no Firebase, no analytics.</li>
 * </ul>
 */
public class MainActivity extends Activity {

    private static final String LOCAL_HOST = "sjpricedesk.local";
    private static final String LOCAL_HOME = "https://" + LOCAL_HOST + "/index.html";
    private static final String OFFLINE_PAGE = "https://" + LOCAL_HOST + "/offline.html";
    private static final String LIVE_BASE = "https://satyanarayanjewellery.github.io/shop";
    private static final String LIVE_HOST = "satyanarayanjewellery.github.io";

    private static final String CHANNEL_PRICE_ALERTS = "price_alerts";
    private static final String PREFS_NATIVE = "sj_native";
    private static final int REQUEST_NOTIFY = 7301;

    /** Paths that must stay fresh between APK releases (served live-first). */
    private static final Set<String> LIVE_FIRST_PATHS = new HashSet<>();
    static {
        LIVE_FIRST_PATHS.add("/shop-config.js");
        LIVE_FIRST_PATHS.add("/catalog/products.json");
        LIVE_FIRST_PATHS.add("/catalog/statutory-rates.json");
    }

    private FrameLayout root;
    private WebView webView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private boolean offlineFallbackShown;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        root = new FrameLayout(this);
        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString()
                + " SJPriceDesk/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);

        webView.setWebViewClient(new ShellClient());
        webView.setWebChromeClient(new ShellChromeClient());
        webView.setDownloadListener(new ShellDownloadListener());
        // Lets the web app raise price-alert notifications; the WebView has no Notification API.
        webView.addJavascriptInterface(new NotificationBridge(), "SJNative");

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
            return;
        }
        webView.loadUrl(LOCAL_HOME);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (customView != null) {
            hideCustomView();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------------------------ views

    private void showCustomView(View view, WebChromeClient.CustomViewCallback callback) {
        if (customView != null) {
            callback.onCustomViewHidden();
            return;
        }
        customView = view;
        customViewCallback = callback;
        webView.setVisibility(View.INVISIBLE);
        root.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void hideCustomView() {
        if (customView == null) {
            return;
        }
        root.removeView(customView);
        webView.setVisibility(View.VISIBLE);
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
        }
        customView = null;
        customViewCallback = null;
    }

    // ------------------------------------------------------------- navigation

    private boolean isAdminPath(Uri uri) {
        String path = uri.getPath();
        if (path == null) {
            return false;
        }
        for (String segment : path.split("/")) {
            if ("admin".equals(segment)) {
                return true;
            }
        }
        return false;
    }

    private void openExternal(Intent intent) {
        try {
            startActivity(intent);
        } catch (RuntimeException e) {
            Toast.makeText(this, R.string.external_app_missing, Toast.LENGTH_LONG).show();
        }
    }

    /** @return true when the WebView must not load the URL itself. */
    private boolean handleNavigation(Uri uri) {
        if (uri == null) {
            return true;
        }
        if (isAdminPath(uri)) {
            Toast.makeText(this, R.string.admin_blocked_message, Toast.LENGTH_LONG).show();
            return true;
        }
        String scheme = uri.getScheme();
        if (scheme == null) {
            return true;
        }
        scheme = scheme.toLowerCase(Locale.ROOT);
        switch (scheme) {
            case "tel":
                openExternal(new Intent(Intent.ACTION_DIAL, uri));
                return true;
            case "mailto":
            case "sms":
            case "market":
            case "intent":
                openExternal(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            case "http":
            case "https": {
                String host = uri.getHost();
                if (LOCAL_HOST.equals(host)) {
                    return false;
                }
                String path = uri.getPath() == null ? "" : uri.getPath();
                if (LIVE_HOST.equals(host) && path.startsWith("/shop/")) {
                    return false;
                }
                // Anything else (socials, maps, partner sites) belongs in the
                // user's browser, not trapped inside this shell.
                openExternal(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
            default:
                return true;
        }
    }

    // ------------------------------------------------------------ interception

    private static boolean isLiveFirst(String path) {
        return LIVE_FIRST_PATHS.contains(path) || path.startsWith("/catalog/media/");
    }

    private static String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private static String encodingFor(String mime) {
        return mime.startsWith("text/") || mime.contains("javascript")
                || mime.contains("json") || mime.contains("xml") ? "UTF-8" : null;
    }

    private static WebResourceResponse emptyResponse(int statusCode, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", statusCode, reason,
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse bundledResponse(String path) {
        String clean = path.startsWith("/") ? path.substring(1) : path;
        if (clean.isEmpty()) {
            clean = "index.html";
        }
        for (String segment : clean.split("/")) {
            if ("..".equals(segment)) {
                return emptyResponse(404, "Not Found");
            }
        }
        try {
            InputStream stream = getAssets().open("www/" + clean);
            String mime = mimeFor(clean);
            return new WebResourceResponse(mime, encodingFor(mime), stream);
        } catch (IOException e) {
            return null;
        }
    }

    /** Network-first fetch for live-first paths; null means "use the bundled copy". */
    private WebResourceResponse fetchLive(String path) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(LIVE_BASE + path).openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(10000);
            connection.setInstanceFollowRedirects(true);
            // WebResourceResponse cannot gunzip; ask the origin for identity.
            connection.setRequestProperty("Accept-Encoding", "identity");
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                connection.disconnect();
                return null;
            }
            String mime = mimeFor(path);
            String reason = connection.getResponseMessage();
            return new WebResourceResponse(mime, encodingFor(mime), status,
                    reason == null ? "OK" : reason, new HashMap<>(), connection.getInputStream());
        } catch (Exception e) {
            if (connection != null) {
                connection.disconnect();
            }
            return null;
        }
    }

    private WebResourceResponse intercept(Uri uri) {
        if (uri == null || !LOCAL_HOST.equals(uri.getHost())) {
            return null;
        }
        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.endsWith("/")) {
            path = (path == null ? "" : path) + "index.html";
        }
        // The bundled service worker must not take over this local origin:
        // offline behaviour is provided by the assets themselves, and a stale
        // cache would fight the live-first rules above.
        if ("/sw.js".equals(path)) {
            return emptyResponse(404, "Not Found");
        }
        if (isLiveFirst(path)) {
            WebResourceResponse live = fetchLive(path);
            if (live != null) {
                return live;
            }
        }
        return bundledResponse(path);
    }

    private void showOfflineFallback() {
        if (!offlineFallbackShown && webView != null) {
            offlineFallbackShown = true;
            webView.loadUrl(OFFLINE_PAGE);
        }
    }

    // ------------------------------------------------------------- notifications

    private boolean isLocalPage() {
        if (webView == null || webView.getUrl() == null) {
            return false;
        }
        return LOCAL_HOST.equals(Uri.parse(webView.getUrl()).getHost());
    }

    private NotificationManager notificationManager() {
        return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    }

    /** "granted", "default" (never asked) or "denied". */
    private String notificationPermissionState() {
        NotificationManager nm = notificationManager();
        if (nm != null && nm.areNotificationsEnabled()) {
            return "granted";
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NATIVE, MODE_PRIVATE);
        return prefs.getBoolean("notify_asked", false) ? "denied" : "default";
    }

    private void requestNotificationPermission() {
        getSharedPreferences(PREFS_NATIVE, MODE_PRIVATE).edit().putBoolean("notify_asked", true).apply();
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFY);
            return;
        }
        dispatchNotificationPermission();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_NOTIFY) {
            dispatchNotificationPermission();
        }
    }

    private void dispatchNotificationPermission() {
        final String state = notificationPermissionState();
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('sj-native-notify-permission',{detail:'" + state + "'}))",
                        null);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void postPriceAlert(String title, String body, String tag) {
        NotificationManager nm = notificationManager();
        if (nm == null) {
            return;
        }
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(
                    CHANNEL_PRICE_ALERTS, getString(R.string.price_alerts_channel),
                    NotificationManager.IMPORTANCE_DEFAULT));
            builder = new Notification.Builder(this, CHANNEL_PRICE_ALERTS);
        } else {
            builder = new Notification.Builder(this);
        }
        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification note = builder
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .build();
        // Same tag per metal: a newer alert replaces the previous one instead of stacking.
        nm.notify(tag, 0, note);
    }

    /** Exposed to the local web app as window.SJNative. */
    private class NotificationBridge {
        @JavascriptInterface
        public String permission() {
            return isLocalPage() ? notificationPermissionState() : "denied";
        }

        @JavascriptInterface
        public void requestPermission() {
            if (!isLocalPage()) {
                return;
            }
            runOnUiThread(MainActivity.this::requestNotificationPermission);
        }

        @JavascriptInterface
        public boolean showPriceAlert(String title, String body, String tag) {
            if (!isLocalPage() || !"granted".equals(notificationPermissionState())) {
                return false;
            }
            String safeTag = (tag == null || tag.isEmpty()) ? "price-alert" : tag;
            if (safeTag.length() > 64) {
                safeTag = safeTag.substring(0, 64);
            }
            postPriceAlert(title == null ? "" : title, body == null ? "" : body, safeTag);
            return true;
        }
    }

    // --------------------------------------------------------------- clients

    private class ShellClient extends WebViewClient {

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleNavigation(request.getUrl());
        }

        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handleNavigation(Uri.parse(url));
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!"GET".equalsIgnoreCase(request.getMethod())) {
                return null;
            }
            return intercept(request.getUrl());
        }

        @Override
        @SuppressWarnings("deprecation")
        public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
            return intercept(Uri.parse(url));
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                showOfflineFallback();
            }
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            if (failingUrl != null && failingUrl.startsWith("https://" + LOCAL_HOST)) {
                showOfflineFallback();
            }
        }
    }

    private class ShellChromeClient extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            showCustomView(view, callback);
        }

        @Override
        public void onHideCustomView() {
            hideCustomView();
        }

        @Override
        public void onReceivedTitle(WebView view, String title) {
            if (title != null && !title.isEmpty()) {
                setTitle(title);
            }
        }
    }

    private class ShellDownloadListener implements DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                    String mimeType, long contentLength) {
            DownloadManager manager = getSystemService(DownloadManager.class);
            if (manager == null || url == null) {
                return;
            }
            String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setMimeType(mimeType);
            request.setTitle(fileName);
            request.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
            try {
                manager.enqueue(request);
                Toast.makeText(MainActivity.this, R.string.download_started, Toast.LENGTH_SHORT).show();
            } catch (RuntimeException e) {
                Toast.makeText(MainActivity.this, R.string.external_app_missing, Toast.LENGTH_LONG).show();
            }
        }
    }
}
