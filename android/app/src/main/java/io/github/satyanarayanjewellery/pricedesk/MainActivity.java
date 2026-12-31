package io.github.satyanarayanjewellery.pricedesk;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.LayoutInflater;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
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
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;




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
 *       maps links open their native apps, user downloads go to the Downloads
 *       folder, video gets real fullscreen, and the private Admin Desk path is
 *       blocked so this customer build can never reach it.</li>
 *   <li>In-app updates: on launch the wrapper checks the signed F-Droid repo
 *       index for a newer versionCode signed with the SAME certificate, downloads
 *       the official APK privately, verifies its SHA-256, and hands it to the
 *       system installer — an in-place update with no uninstall and no
 *       loss of local data. The blocking gate starts that download and the
 *       installer by itself, so the only press is Android's own Install
 *       confirmation — and Android skips even that (silent self-update) where
 *       its conditions are met. Installs from a different key (e.g. a debug
 *       APK) get a clear one-time uninstall/reinstall explanation instead.</li>
 *   <li>No AndroidX, no Google Play services, no Firebase, no analytics.</li>
 * </ul>
 */
public class MainActivity extends Activity {

    private static final String LOCAL_HOST = "sjpricedesk.local";
    private static final String LOCAL_HOME = "https://" + LOCAL_HOST + "/index.html";
    private static final String OFFLINE_PAGE = "https://" + LOCAL_HOST + "/offline.html";
    private static final String LIVE_BASE = "https://satyanarayanjewellery.github.io/shop";
    private static final String LIVE_HOST = "satyanarayanjewellery.github.io";
    private static final String UPDATE_REPO_URL = LIVE_BASE + "/fdroid/repo/";
    private static final String UPDATE_INDEX_URL = UPDATE_REPO_URL + "index-v1.json";
    private static final String UPDATE_APK_PATTERN = "^sj-price-desk-[0-9]+\\.[0-9]+\\.[0-9]+\\.apk$";
    private static final String UPDATE_APK_FILE_PATTERN =
            "^sj-price-desk-[0-9]+\\.[0-9]+\\.[0-9]+(?:[- ]\\(?[0-9]+\\)?)?\\.apk$";
    private static final String UPDATE_PREFS = "sj_updater";
    private static final String PREF_LAST_CHECK = "last_check";
    private static final String PREF_PENDING_ID = "pending_download_id";
    private static final String PREF_PENDING_HASH = "pending_hash";
    private static final String PREF_PENDING_VERSION = "pending_version";
    private static final String PREF_PENDING_APK = "pending_apk";
    private static final String PREF_ONBOARDING_SEEN = "install_permission_onboarding_seen";
    private static final String PREF_REQUESTED_VERSION = "requested_update_version";
    private static final String PREF_BLOCK_CODE = "block_code";
    private static final String PREF_BLOCK_VERSION = "block_version";
    private static final String PREF_BLOCK_APK = "block_apk";
    private static final String PREF_BLOCK_HASH = "block_hash";
    private static final String PREF_BLOCK_SAME_SIGNER = "block_same_signer";
    // Version Android's installer has already been shown for, so a cancelled
    // install waits for the Update button instead of re-opening the dialog.
    private static final String PREF_PROMPTED_VERSION = "installer_prompted_version";
    private static final String UPDATE_CACHE_DIR = "update-apk";
    private static final String EXTRA_UPDATE_SESSION_ID = "sj_update_session_id";
    // Check on every open; short guard only avoids duplicate fetches between onCreate/onResume.
    private static final long UPDATE_CHECK_INTERVAL_MS = 30 * 1000L;
    private static final long DOWNLOAD_POLL_INTERVAL_MS = 3000L;
    private static final int HTTP_TIMEOUT_MS = 8000;

    private static final String CHANNEL_PRICE_ALERTS = "price_alerts";
    private static final String TAG = "SJPriceDesk";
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
    private View loadingOverlay;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private boolean offlineFallbackShown;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private BroadcastReceiver downloadReceiver;
    private View updateGateView;
    private Button updateGateButton;
    private ProgressBar updateGateProgress;
    private AlertDialog permissionDialog;
    private boolean verificationInProgress;
    private boolean installSessionInProgress;
    private volatile int activeInstallSessionId = -1;
    // True while the committed session asked Android to skip user action, and
    // whether the one retry that asks for user action has already been used.
    private boolean installRequestedSilent;
    private boolean installRetriedWithUserAction;
    // True once the update gate has auto-started its download by itself.
    private boolean gateUpdateStarted;
    private Uri pendingInstallUri;
    private final Runnable downloadPoll = () -> {
        if (isFinishing() || isDestroyed() || verificationInProgress || installSessionInProgress) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        long id = prefs.getLong(PREF_PENDING_ID, -1L);
        String version = prefs.getString(PREF_PENDING_VERSION, "");
        if (id <= 0 || (!version.isEmpty()
                && version.equals(prefs.getString(PREF_PROMPTED_VERSION, "")))) return;
        handleDownloadComplete(id);
        if (prefs.getLong(PREF_PENDING_ID, -1L) == id
                && !verificationInProgress && !installSessionInProgress) scheduleDownloadPoll();
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        root = new FrameLayout(this);
        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        // Branded loading screen: covers the WebView until the page finishes
        // loading (see ShellClient.onPageFinished).
        loadingOverlay = LayoutInflater.from(this)
                .inflate(R.layout.loading_overlay, root, false);
        root.addView(loadingOverlay);
        setContentView(root);

        // The launcher icon wears the season before the first frame is drawn.
        syncLauncherIcon();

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

        registerDownloadReceiver();
        registerInstallReceiver();
        boolean gateShown = restoreBlockingGate();
        checkForUpdate();

        if (gateShown) return;
        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
            // The restored page is already loaded; no new navigation will
            // fire onPageFinished, so dismiss the loading screen here.
            hideLoading();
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
        mainHandler.removeCallbacks(downloadPoll);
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
        checkForUpdate();
        resumeRequestedUpdate();
        scheduleDownloadPoll();
        cleanupOwnedUpdateDownloads(getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE)
                .getLong(PREF_PENDING_ID, -1L));
        maybeShowInstallPermissionOnboarding();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacks(downloadPoll);
        if (permissionDialog != null) {
            permissionDialog.dismiss();
            permissionDialog = null;
        }
        if (downloadReceiver != null) {
            try {
                unregisterReceiver(downloadReceiver);
            } catch (IllegalArgumentException ignored) {
                // Receiver was never registered.
            }
            downloadReceiver = null;
        }
        if (installReceiver != null) {
            try {
                unregisterReceiver(installReceiver);
            } catch (IllegalArgumentException ignored) {
                // Receiver was never registered.
            }
            installReceiver = null;
        }
        updateExecutor.shutdownNow();
        if (webView != null) {
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ----------------------------------------------------------- in-app updates

    /** Background check against the shop's signed F-Droid repository index. */
    private void checkForUpdate() {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        long now = System.currentTimeMillis();
        if (now - prefs.getLong(PREF_LAST_CHECK, 0L) < UPDATE_CHECK_INTERVAL_MS) {
            return;
        }
        prefs.edit().putLong(PREF_LAST_CHECK, now).apply();
        updateExecutor.execute(() -> {
            try {
                JSONObject candidate = parseLatestUpdate(httpGet(UPDATE_INDEX_URL));
                if (candidate == null) return;
                int code = candidate.optInt("versionCode", -1);
                if (code <= BuildConfig.VERSION_CODE) return;
                String signer = candidate.optString("signer", "");
                String ownSigner = ownSignerSha256();
                boolean sameSigner = !ownSigner.isEmpty() && signer.equalsIgnoreCase(ownSigner);
                String apkName = candidate.optString("apkName", "");
                String hash = candidate.optString("hash", "");
                String versionName = candidate.optString("versionName", "");
                if (!apkName.matches(UPDATE_APK_PATTERN)
                        || !hash.matches("^[0-9a-fA-F]{64}$")) {
                    return;
                }
                // Mandatory update gate: an outdated install cannot open the
                // desk; it shows an Update button that installs in place.
                mainHandler.post(() -> showUpdateGate(versionName, apkName, hash, sameSigner, code));
            } catch (Exception ignored) {
                // Offline, repo unavailable or malformed index: never disturb the price desk.
            }
        });
    }

    /** Latest published APK for this package, or null when nothing newer exists. */
    private static JSONObject parseLatestUpdate(String json) throws Exception {
        JSONObject root = new JSONObject(json);
        JSONObject packages = root.optJSONObject("packages");
        if (packages == null) return null;
        JSONArray apks = packages.optJSONArray(BuildConfig.APPLICATION_ID);
        if (apks == null) return null;
        JSONObject best = null;
        int bestCode = BuildConfig.VERSION_CODE;
        for (int i = 0; i < apks.length(); i++) {
            JSONObject apk = apks.getJSONObject(i);
            int code = apk.optInt("versionCode", -1);
            if (code > bestCode) {
                bestCode = code;
                best = apk;
            }
        }
        return best;
    }

    /** SHA-256 of this install's signing certificate, for in-place update gating. */
    private String ownSignerSha256() throws Exception {
        PackageManager pm = getPackageManager();
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= 28) {
            PackageInfo info = pm.getPackageInfo(getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            sigs = info.signingInfo != null ? info.signingInfo.getApkContentsSigners() : new Signature[0];
        } else {
            PackageInfo info = pm.getPackageInfo(getPackageName(), PackageManager.GET_SIGNATURES);
            sigs = info.signatures != null ? info.signatures : new Signature[0];
        }
        if (sigs.length == 0) return "";
        return sha256Hex(sigs[0].toByteArray());
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder out = new StringBuilder(digest.length * 2);
        for (byte b : digest) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }

    private static String httpGet(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod("GET");
        connection.setConnectTimeout(HTTP_TIMEOUT_MS);
        connection.setReadTimeout(HTTP_TIMEOUT_MS);
        connection.setUseCaches(false);
        connection.setRequestProperty("Cache-Control", "no-cache");
        connection.setRequestProperty("Accept-Encoding", "identity");
        try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } finally {
            connection.disconnect();
        }
    }

    /** Some OEMs omit ACTION_DOWNLOAD_COMPLETE; polling also catches those downloads. */
    private void scheduleDownloadPoll() {
        mainHandler.removeCallbacks(downloadPoll);
        if (isFinishing() || isDestroyed() || verificationInProgress || installSessionInProgress) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String version = prefs.getString(PREF_PENDING_VERSION, "");
        if (prefs.getLong(PREF_PENDING_ID, -1L) <= 0 || (!version.isEmpty()
                && version.equals(prefs.getString(PREF_PROMPTED_VERSION, "")))) return;
        mainHandler.postDelayed(downloadPoll, DOWNLOAD_POLL_INTERVAL_MS);
    }

    private void registerDownloadReceiver() {
        downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                handleDownloadComplete(intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L));
            }
        };
        // ACTION_DOWNLOAD_COMPLETE is a protected system broadcast: Android
        // expects no exported flag for receivers registered only for system
        // broadcasts, so plain registration is both required and safest here.
        registerReceiver(downloadReceiver,
                new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
    }

    /** The broadcast and the resume path use the same integrity check before installation. */
    private void handleDownloadComplete(long id) {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        if (id < 0 || id != prefs.getLong(PREF_PENDING_ID, -1L)
                || verificationInProgress || installSessionInProgress) return;
        String pendingVersion = prefs.getString(PREF_PENDING_VERSION, "");
        // A duplicate DownloadManager completion must not reopen Android's
        // installer after the user has already seen (and possibly cancelled) it.
        if (!pendingVersion.isEmpty()
                && pendingVersion.equals(prefs.getString(PREF_PROMPTED_VERSION, ""))) return;
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        if (dm == null) {
            failUpdate("Update download failed. Tap Update to try again.");
            return;
        }
        DownloadManager.Query query = new DownloadManager.Query().setFilterById(id);
        try (Cursor row = dm.query(query)) {
            if (row == null || !row.moveToFirst()) {
                failUpdate("Update download failed. Tap Update to try again.");
                return;
            }
            int status = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            if (status == DownloadManager.STATUS_RUNNING || status == DownloadManager.STATUS_PENDING
                    || status == DownloadManager.STATUS_PAUSED) {
                scheduleDownloadPoll();
                return;
            }
            if (status != DownloadManager.STATUS_SUCCESSFUL) {
                failUpdate("Update download failed. Tap Update to try again.");
                return;
            }
        } catch (RuntimeException e) {
            failUpdate("Update download failed. Tap Update to try again.");
            return;
        }
        // Prefer our known private destination; some OEM DownloadManagers
        // return a Uri that this app cannot open even though the file exists.
        Uri downloadedUri = resolveDownloadedUri(dm, id);
        if (downloadedUri == null) {
            try {
                downloadedUri = dm.getUriForDownloadedFile(id);
            } catch (RuntimeException ignored) {
                // The download row or pending filename is the remaining fallback.
            }
        }
        if (downloadedUri == null) {
            failUpdate("Update download failed. Tap Update to try again.");
            return;
        }
        final Uri uri = downloadedUri;
        String expected = prefs.getString(PREF_PENDING_HASH, "");
        String apkName = prefs.getString(PREF_PENDING_APK, "");
        if (apkName.isEmpty()) apkName = prefs.getString(PREF_BLOCK_APK, "");
        if (!expected.matches("^[0-9a-fA-F]{64}$") || !apkName.matches(UPDATE_APK_PATTERN)) {
            failUpdate("Update download failed integrity check. Please try again.");
            return;
        }
        final String verifiedName = apkName;
        if (prefs.getString(PREF_REQUESTED_VERSION, "").isEmpty() && !pendingVersion.isEmpty()) {
            prefs.edit().putString(PREF_REQUESTED_VERSION, pendingVersion).apply();
        }
        verificationInProgress = true;
        showUpdateBusy();
        updateExecutor.execute(() -> {
            try {
                Uri verifiedUri = stageVerifiedUpdate(uri, expected, verifiedName);
                mainHandler.post(() -> {
                    verificationInProgress = false;
                    if (verifiedUri != null) {
                        installApk(verifiedUri);
                    } else {
                        failUpdate("Update download failed integrity check. Please try again.");
                    }
                });
            } catch (Exception e) {
                mainHandler.post(() -> {
                    verificationInProgress = false;
                    failUpdate("Could not verify the update. Tap Update to try again.");
                });
            }
        });
    }

    /** Local file Uri for a completed updater download, across OEM DownloadManager variants. */
    private Uri resolveDownloadedUri(DownloadManager dm, long id) {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String apkName = prefs.getString(PREF_PENDING_APK, "");
        if (apkName.isEmpty()) apkName = prefs.getString(PREF_BLOCK_APK, "");
        Uri privateUri = privateUpdateUri(apkName);
        if (privateUri != null) return privateUri;
        try (Cursor row = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (row != null && row.moveToFirst()) {
                int index = row.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
                String local = index >= 0 ? row.getString(index) : null;
                if (local != null && !local.isEmpty()) return Uri.parse(local);
            }
        } catch (RuntimeException ignored) {
            // Fall back to DownloadManager.getUriForDownloadedFile().
        }
        return null;
    }

    private Uri privateUpdateUri(String name) {
        if (name == null || !name.matches(UPDATE_APK_FILE_PATTERN)) return null;
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) return null;
        File file = new File(dir, name);
        return file.isFile() ? Uri.fromFile(file) : null;
    }

    /** Stage and hash the same bytes, then serve only that verified copy to Android. */
    private Uri stageVerifiedUpdate(Uri uri, String expected, String apkName) throws IOException {
        if (!apkName.matches(UPDATE_APK_PATTERN)) throw new IOException("Invalid update filename");
        File dir = new File(getCacheDir(), UPDATE_CACHE_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create update cache");
        File temp = File.createTempFile("update-", ".tmp", dir);
        try {
            MessageDigest md;
            try {
                md = MessageDigest.getInstance("SHA-256");
            } catch (Exception e) {
                throw new IOException(e);
            }
            try (InputStream in = getContentResolver().openInputStream(uri);
                 OutputStream out = new FileOutputStream(temp)) {
                if (in == null) throw new IOException("Cannot read update download");
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                }
            }
            StringBuilder hash = new StringBuilder(64);
            for (byte b : md.digest()) hash.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            if (!expected.equalsIgnoreCase(hash.toString())) return null;
            File target = new File(dir, apkName);
            if (target.exists() && !target.delete()) throw new IOException("Cannot replace cached update");
            if (!temp.renameTo(target)) throw new IOException("Cannot save verified update");
            return Uri.parse("content://" + getPackageName() + ".updateapk")
                    .buildUpon().appendPath("cache").appendPath(apkName).build();
        } finally {
            temp.delete();
        }
    }

    private void clearPendingDownload() {
        mainHandler.removeCallbacks(downloadPoll);
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        long id = prefs.getLong(PREF_PENDING_ID, -1L);
        prefs.edit().remove(PREF_PENDING_ID).remove(PREF_PENDING_HASH)
                .remove(PREF_PENDING_VERSION).remove(PREF_PENDING_APK).apply();
        installRequestedSilent = false;
        installRetriedWithUserAction = false;
        pendingInstallUri = null;
        if (id > 0) {
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm != null) {
                try { dm.remove(id); } catch (RuntimeException ignored) { }
            }
        }
    }

    private void clearPendingUpdate() {
        clearPendingDownload();
        installSessionInProgress = false;
        activeInstallSessionId = -1;
        getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE).edit().remove(PREF_REQUESTED_VERSION)
                .remove(PREF_PROMPTED_VERSION).apply();
        cleanupOwnedUpdateDownloads(-1L);
    }

    /** Remove only downloads queued by this updater; never scan or delete public user files. */
    private void cleanupOwnedUpdateDownloads(long keepId) {
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        if (dm == null) {
            if (keepId < 0) cleanupPrivateUpdateFiles();
            return;
        }
        ArrayList<Long> stale = new ArrayList<>();
        try (Cursor row = dm.query(new DownloadManager.Query())) {
            if (row != null) {
                int idIndex = row.getColumnIndex(DownloadManager.COLUMN_ID);
                int uriIndex = row.getColumnIndex(DownloadManager.COLUMN_URI);
                int titleIndex = row.getColumnIndex(DownloadManager.COLUMN_TITLE);
                if (idIndex >= 0 && uriIndex >= 0 && titleIndex >= 0) {
                    while (row.moveToNext()) {
                        long id = row.getLong(idIndex);
                        if (id == keepId) continue;
                        String uri = row.getString(uriIndex);
                        String title = row.getString(titleIndex);
                        if (isCustomerUpdateDownload(uri, title)) stale.add(id);
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // Scoped storage and OEM DownloadManager variants may restrict history access.
        }
        if (!stale.isEmpty()) {
            long[] ids = new long[stale.size()];
            for (int i = 0; i < stale.size(); i++) ids[i] = stale.get(i);
            try { dm.remove(ids); } catch (RuntimeException ignored) { }
        }
        if (keepId < 0) cleanupPrivateUpdateFiles();
    }

    private static boolean isCustomerUpdateDownload(String uri, String title) {
        if (uri == null || title == null || !title.startsWith("SJ Price Desk ")
                || !uri.startsWith(UPDATE_REPO_URL)) return false;
        return uri.substring(UPDATE_REPO_URL.length()).matches(UPDATE_APK_PATTERN);
    }

    private void cleanupPrivateUpdateFiles() {
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir != null && dir.isDirectory()) {
            File[] files = dir.listFiles();
            if (files != null) {
                for (File file : files) {
                    if (file.isFile() && file.getName().matches(UPDATE_APK_FILE_PATTERN)) file.delete();
                }
            }
        }
        File cache = new File(getCacheDir(), UPDATE_CACHE_DIR);
        File[] staged = cache.listFiles();
        if (staged != null) {
            for (File file : staged) {
                if (file.isFile()) file.delete();
            }
        }
    }

    private void failUpdate(String message) {
        clearPendingUpdate();
        resetUpdateGate();
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private boolean canInstallUpdates() {
        return Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
    }

    private void startUpdateDownload(String apkName, String hash, String versionName) {
        if (isFinishing() || isDestroyed() || verificationInProgress || installSessionInProgress) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        prefs.edit().putString(PREF_REQUESTED_VERSION, versionName).apply();
        if (!canInstallUpdates()) {
            resetUpdateGate();
            showInstallPermissionDialog(versionName, false);
            return;
        }
        showUpdateBusy();
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        if (dm == null) {
            failUpdate("Could not start the update download. Tap Update to try again.");
            return;
        }

        long existingId = prefs.getLong(PREF_PENDING_ID, -1L);
        if (existingId > 0 && versionName.equals(prefs.getString(PREF_PENDING_VERSION, ""))
                && hash.equalsIgnoreCase(prefs.getString(PREF_PENDING_HASH, ""))) {
            DownloadManager.Query query = new DownloadManager.Query();
            query.setFilterById(existingId);
            try (Cursor row = dm.query(query)) {
                if (row != null && row.moveToFirst()) {
                    int status = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    if (status == DownloadManager.STATUS_SUCCESSFUL) {
                        handleDownloadComplete(existingId);
                        return;
                    } else if (status == DownloadManager.STATUS_RUNNING || status == DownloadManager.STATUS_PENDING
                            || status == DownloadManager.STATUS_PAUSED) {
                        scheduleDownloadPoll();
                        return;
                    }
                }
            } catch (RuntimeException ignored) {
                // The download may have been removed from Android's Downloads list.
            }
            clearPendingDownload();
        }

        installRequestedSilent = false;
        installRetriedWithUserAction = false;
        pendingInstallUri = null;
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(UPDATE_REPO_URL + apkName));
        req.setMimeType("application/vnd.android.package-archive");
        req.setTitle("SJ Price Desk " + versionName);
        req.setDescription("In-place update — your saved data stays on the phone");
        // Keep updater APKs out of public Downloads; they are temporary installer input.
        req.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, apkName);
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        req.setAllowedOverMetered(true);
        req.setAllowedOverRoaming(true);
        long id;
        try {
            id = dm.enqueue(req);
        } catch (RuntimeException e) {
            failUpdate("Could not start the update download. Tap Update to try again.");
            return;
        }
        prefs.edit().putLong(PREF_PENDING_ID, id).putString(PREF_PENDING_HASH, hash)
                .putString(PREF_PENDING_VERSION, versionName)
                .putString(PREF_PENDING_APK, apkName).apply();
        scheduleDownloadPoll();
        Toast.makeText(this, "Downloading SJ Price Desk " + versionName + "…", Toast.LENGTH_LONG).show();
    }

    private static final String ACTION_INSTALL_STATUS = "io.github.satyanarayanjewellery.pricedesk.INSTALL_STATUS";
    private BroadcastReceiver installReceiver;

    /**
     * Receives the PackageInstaller result. When Android needs the user's confirmation it hands
     * back the system install dialog, which opens directly (no "Open with" app chooser).
     */
    private void registerInstallReceiver() {
        installReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int sessionId = intent.getIntExtra(EXTRA_UPDATE_SESSION_ID, -1);
                if (sessionId < 0 || sessionId != activeInstallSessionId) return;
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    if (wasInstallerPrompted()) return;
                    Intent confirm;
                    if (Build.VERSION.SDK_INT >= 33) {
                        confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
                    } else {
                        confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    }
                    boolean launched = false;
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try {
                            startActivity(confirm);
                            launched = true;
                        } catch (RuntimeException ignored) {
                            // OEM refused this hand-off; use the verified APK below.
                        }
                    }
                    if (launched) {
                        markInstallerPrompted();
                        // Android owns the confirmation now. Do not leave the gate
                        // disabled if the user cancels and Android sends no result.
                        installSessionInProgress = false;
                        resetUpdateGate();
                    } else {
                        installSessionInProgress = false;
                        activeInstallSessionId = -1;
                        if (pendingInstallUri != null
                                && openSystemInstaller(pendingInstallUri)) {
                            finishClassicInstallerLaunch();
                        } else {
                            failUpdate("Could not open Android's installer. Tap Update to try again.");
                        }
                    }
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    installSessionInProgress = false;
                    clearPendingUpdate();
                } else {
                    installSessionInProgress = false;
                    String statusMessage = intent.getStringExtra(
                            PackageInstaller.EXTRA_STATUS_MESSAGE);
                    if (wasInstallerPrompted()) {
                        // The user already saw Android's Install screen. A cancel or
                        // failure here must never reopen the installer — that would
                        // loop (reopen → cancel → reopen) and surface as "keeps
                        // stopping". Keep the verified download for an explicit
                        // retry from the Update button instead.
                        activeInstallSessionId = -1;
                        resetUpdateGate();
                        String message = status == PackageInstaller.STATUS_FAILURE_ABORTED
                                ? "Update cancelled. Tap Update to try again."
                                : installFailureMessage(statusMessage);
                        Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show();
                    } else if (installRequestedSilent && !installRetriedWithUserAction
                            && pendingInstallUri != null) {
                        // Some OEMs refuse silent sessions before any Install screen.
                        activeInstallSessionId = -1;
                        installRetriedWithUserAction = true;
                        installDownloadedApk(pendingInstallUri, false);
                    } else if (pendingInstallUri != null
                            && openSystemInstaller(pendingInstallUri)) {
                        finishClassicInstallerLaunch();
                    } else {
                        failUpdate(installFailureMessage(statusMessage));
                    }
                }
            }
        };
        IntentFilter filter = new IntentFilter(ACTION_INSTALL_STATUS);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(installReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(installReceiver, filter);
        }
    }

    /** Installs the downloaded APK via PackageInstaller: same signer + higher versionCode = in-place update. */
    private void installApk(Uri uri) {
        // Ask for a silent self-update session wherever it can be honoured (the
        // Android 12+ eligibility check is inside installDownloadedApk): where
        // Android's silent self-update conditions are met - this app updating
        // itself, same signer, current targetSdk, install permission held, and
        // UPDATE_PACKAGES_WITHOUT_USER_ACTION declared - the update installs
        // with no system confirmation at all. Where the system or OEM firmware
        // refuses that session, the status receiver / catch below retries once
        // with user action, so the fallback is Android's own Install screen,
        // just without giving up on silence up front for any device family.
        installDownloadedApk(uri, true);
    }

    private void installDownloadedApk(Uri uri, boolean allowSilentInstall) {
        if (isFinishing() || isDestroyed() || installSessionInProgress) return;
        if (!canInstallUpdates()) {
            resetUpdateGate();
            showInstallPermissionDialog(getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE)
                    .getString(PREF_PENDING_VERSION, "update"), false);
            return;
        }
        installSessionInProgress = true;
        activeInstallSessionId = -1;
        // Silent first (restored in v1.1.36): v1.1.33/1.1.34 forced
        // USER_ACTION_REQUIRED on every device, and on some firmwares the
        // download then finished with no Install screen at all — the
        // required-action confirm hand-off never surfaced (reported on
        // Infinix/XOS, both apps). Ask for a silent self-update session
        // wherever Android 12+ can honour it; the status receiver and the
        // catch below retry once with user action when the system or OEM
        // refuses silence, and the classic installer is the last resort.
        // Silent is tried first, never depended on alone.
        installRequestedSilent = allowSilentInstall
                && Build.VERSION.SDK_INT >= 31 && canInstallUpdates();
        pendingInstallUri = uri;
        showUpdateBusy();
        updateExecutor.execute(() -> {
            PackageInstaller installer = null;
            int sessionId = -1;
            try {
                installer = getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params =
                        new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getPackageName());
                if (Build.VERSION.SDK_INT >= 29) {
                    // Silent where eligible above; on the retry (and before
                    // Android 12) Android shows its own Install screen instead.
                    params.setRequireUserAction(installRequestedSilent
                            ? PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED
                            : PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
                }
                sessionId = installer.createSession(params);
                activeInstallSessionId = sessionId;
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    try (InputStream in = getContentResolver().openInputStream(uri);
                         OutputStream out = session.openWrite("base.apk", 0, -1)) {
                        if (in == null) throw new IOException("Cannot read verified update");
                        byte[] buffer = new byte[64 * 1024];
                        int read;
                        while ((read = in.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                        }
                        session.fsync(out);
                    }
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= 31) {
                        flags |= PendingIntent.FLAG_MUTABLE;
                    }
                    Intent statusIntent = new Intent(ACTION_INSTALL_STATUS).setPackage(getPackageName())
                            .putExtra(EXTRA_UPDATE_SESSION_ID, sessionId);
                    PendingIntent statusPending = PendingIntent.getBroadcast(this, sessionId, statusIntent, flags);
                    session.commit(statusPending.getIntentSender());
                }
            } catch (Exception e) {
                if (installer != null && sessionId >= 0) {
                    try { installer.abandonSession(sessionId); } catch (RuntimeException ignored) { }
                }
                mainHandler.post(() -> {
                    installSessionInProgress = false;
                    activeInstallSessionId = -1;
                    if (installRequestedSilent && !installRetriedWithUserAction) {
                        // Same OEM silent-session refusal as in the status
                        // receiver: retry once with user action required.
                        installRetriedWithUserAction = true;
                        installDownloadedApk(uri, false);
                    } else if (openSystemInstaller(uri)) {
                        // Classic installer intent launched; keep the pending
                        // download so a cancelled install can retry from Update.
                        finishClassicInstallerLaunch();
                    } else {
                        failUpdate("Could not start the update. Tap Update to try again.");
                    }
                });
            }
        });
    }


    /** Reset updater state after the classic installer screen has been launched. */
    private void finishClassicInstallerLaunch() {
        installSessionInProgress = false;
        activeInstallSessionId = -1;
        installRequestedSilent = false;
        installRetriedWithUserAction = false;
        pendingInstallUri = null;
        resetUpdateGate();
    }

    /**
     * Last-resort classic installer intent (the pre-session flow). Used only
     * when PackageInstaller sessions are refused even with user action, e.g.
     * by OEM firmware that blocks session installs from sideloaded apps; the
     * user confirms in Android's installer screen.
     *
     * <p>The APK is handed over as a content:// Uri (see UpdateApkProvider),
     * never file://: since Android 7 a file:// intent to another app throws
     * FileUriExposedException, which was swallowed here and read on the phone
     * as "download finished, nothing happens" whenever DownloadManager had
     * handed this updater a file path instead of a content Uri.
     */
    private boolean openSystemInstaller(Uri uri) {
        if (uri == null || isFinishing() || isDestroyed()) return false;
        try {
            Uri installerUri = installerUriFor(uri);
            if (installerUri == null) return false;
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(installerUri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            install.setClipData(ClipData.newRawUri("Update APK", installerUri));
            startActivity(install);
            markInstallerPrompted();
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** content:// Uri the system installer may read; never hand out file://. */
    private Uri installerUriFor(Uri uri) {
        if (uri == null) return null;
        String authority = getPackageName() + ".updateapk";
        if ("content".equals(uri.getScheme()) && authority.equals(uri.getAuthority())) return uri;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String pending = prefs.getString(PREF_PENDING_APK, "");
        if (privateUpdateUri(pending) != null) {
            return Uri.withAppendedPath(Uri.parse("content://" + authority), pending);
        }
        if ("file".equals(uri.getScheme())) {
            String name = uri.getLastPathSegment();
            if (privateUpdateUri(name) == null) return null;
            return Uri.withAppendedPath(Uri.parse("content://" + authority), name);
        }
        return uri;
    }

    /** Human-readable install failure, naming the Android reason when it gives one. */
    private static String installFailureMessage(String statusMessage) {
        String detail = statusMessage == null || statusMessage.trim().isEmpty()
                ? "" : " (" + statusMessage.trim() + ")";
        if (statusMessage != null
                && statusMessage.toLowerCase(Locale.ROOT).contains("signature")) {
            return "The update was not installed" + detail
                    + ". This copy was signed with a different key: uninstall it once,"
                    + " then install the current version from the shop's F-Droid repo."
                    + " Future updates will install in place.";
        }
        return "The update was not installed" + detail
                + ". Tap Update to try again.";
    }

    /** One-time setup on first open; update permission is a special Android setting, not a runtime prompt. */
    private void maybeShowInstallPermissionOnboarding() {
        if (isFinishing() || isDestroyed()) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        if (prefs.getBoolean(PREF_ONBOARDING_SEEN, false)) return;
        if (canInstallUpdates()) {
            prefs.edit().putBoolean(PREF_ONBOARDING_SEEN, true).apply();
            return;
        }
        showInstallPermissionDialog(null, true);
    }

    private void showInstallPermissionDialog(String versionName, boolean onboarding) {
        if (isFinishing() || isDestroyed() || (permissionDialog != null && permissionDialog.isShowing())) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        prefs.edit().putBoolean(PREF_ONBOARDING_SEEN, true).apply();
        String title = onboarding ? "Enable one-tap updates" : "Update ready: " + versionName;
        String message = onboarding
                ? "Allow SJ Price Desk to install updates from this source. Enable this once so future updates can download and install after you tap Update. Android may still ask you to confirm or scan an update."
                : "Allow SJ Price Desk to install updates. Once enabled, this update will continue automatically. Android may still ask you to confirm or scan it.";
        permissionDialog = new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("Enable", (dialog, which) -> openInstallPermissionSettings())
                .setNegativeButton(onboarding ? "Not now" : "Later", (dialog, which) -> cancelUpdateRequest())
                .setOnCancelListener(dialog -> cancelUpdateRequest())
                .create();
        permissionDialog.setOnDismissListener(dialog -> {
            if (permissionDialog == dialog) permissionDialog = null;
        });
        permissionDialog.show();
    }

    private void openInstallPermissionSettings() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException e) {
            try {
                startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
            } catch (RuntimeException fallback) {
                resetUpdateGate();
                Toast.makeText(this, "Open Android Settings and allow this app to install updates.",
                        Toast.LENGTH_LONG).show();
            }
        }
    }

    private void cancelUpdateRequest() {
        clearPendingUpdate();
        resetUpdateGate();
    }

    /** Resume only an update the user explicitly requested, never a newly discovered version. */
    private void resumeRequestedUpdate() {
        if (isFinishing() || isDestroyed() || updateGateView == null
                || verificationInProgress || installSessionInProgress) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String requested = prefs.getString(PREF_REQUESTED_VERSION, "");
        if (requested.isEmpty() && prefs.getLong(PREF_PENDING_ID, -1L) > 0) {
            // A download started by an older wrapper is still an explicit user request.
            requested = prefs.getString(PREF_PENDING_VERSION, "");
        }
        // Android's installer was already shown for this version: keep the
        // Update button for an explicit retry rather than re-opening the
        // system dialog every time the app returns to the foreground.
        if (!requested.isEmpty()
                && requested.equals(prefs.getString(PREF_PROMPTED_VERSION, ""))) return;
        if (requested.isEmpty() || !requested.equals(prefs.getString(PREF_BLOCK_VERSION, ""))
                || !prefs.getBoolean(PREF_BLOCK_SAME_SIGNER, false)) return;
        if (!canInstallUpdates()) {
            resetUpdateGate();
            return;
        }
        startUpdateDownload(prefs.getString(PREF_BLOCK_APK, ""),
                prefs.getString(PREF_BLOCK_HASH, ""), requested);
    }

    /** Re-show the blocking gate offline until this install reaches the required version. */
    private boolean restoreBlockingGate() {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        int blockCode = prefs.getInt(PREF_BLOCK_CODE, 0);
        if (blockCode <= BuildConfig.VERSION_CODE) {
            if (blockCode > 0 || BuildConfig.VERSION_NAME.equals(prefs.getString(PREF_PENDING_VERSION, ""))) {
                clearPendingUpdate();
            }
            prefs.edit().remove(PREF_BLOCK_CODE).remove(PREF_BLOCK_VERSION)
                    .remove(PREF_BLOCK_APK).remove(PREF_BLOCK_HASH)
                    .remove(PREF_BLOCK_SAME_SIGNER).apply();
            return false;
        }
        showUpdateGate(
                prefs.getString(PREF_BLOCK_VERSION, ""),
                prefs.getString(PREF_BLOCK_APK, ""),
                prefs.getString(PREF_BLOCK_HASH, ""),
                prefs.getBoolean(PREF_BLOCK_SAME_SIGNER, false),
                blockCode);
        return true;
    }

    /** Full-screen, non-dismissible update gate: old versions cannot open the desk. */
    private void showUpdateGate(String versionName, String apkName, String hash,
                                boolean sameSigner, int code) {
        if (isFinishing() || isDestroyed() || updateGateView != null) return;
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        prefs.edit()
                .putInt(PREF_BLOCK_CODE, code)
                .putString(PREF_BLOCK_VERSION, versionName)
                .putString(PREF_BLOCK_APK, apkName)
                .putString(PREF_BLOCK_HASH, hash)
                .putBoolean(PREF_BLOCK_SAME_SIGNER, sameSigner)
                .apply();

        LinearLayout gate = new LinearLayout(this);
        gate.setOrientation(LinearLayout.VERTICAL);
        gate.setGravity(Gravity.CENTER);
        gate.setBackgroundColor(Color.parseColor("#0B0708"));
        int pad = (int) (28 * getResources().getDisplayMetrics().density);
        gate.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Update required");
        title.setTextColor(Color.parseColor("#E5C55B"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setGravity(Gravity.CENTER);
        title.setTypeface(null, Typeface.BOLD);

        // Say plainly what happens now: the gate starts the verified download by
        // itself, so the only press left is Android's own Install confirmation,
        // which disappears entirely when the platform grants the silent session.
        TextView msg = new TextView(this);
        msg.setText(!sameSigner
                ? "A new version (" + versionName + ") is ready, but this install has a different signing key"
                        + " (such as a debug APK). Uninstall it once and install SJ Price Desk from the shop's"
                        + " F-Droid repository; future updates will then install in place."
                : "Version " + versionName + " is ready. Press Install once if Android asks:"
                        + " the update installs in place and your saved rates and alerts stay intact."
                        + " Android may ask again on future updates.");
        msg.setTextColor(Color.parseColor("#EDE3D3"));
        msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        msg.setGravity(Gravity.CENTER);

        // Why a tap may still appear, on the gate itself, so a screenshot of the
        // phone tells us which Android rule is stopping the silent path.
        TextView hint = new TextView(this);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        hint.setTextColor(Color.parseColor("#B8A98A"));
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, pad / 2, 0, 0);
        if (!canInstallUpdates()) {
            hint.setText("Allow \u201cInstall unknown apps\u201d for this app in Android Settings to update in place.");
        } else if (Build.VERSION.SDK_INT < 31) {
            hint.setText("Android " + Build.VERSION.RELEASE + " always asks before an update installs.");
        } else {
            hint.setText("Android " + Build.VERSION.RELEASE
                    + ": any Install screen here is Android's own security check.");
        }

        ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setVisibility(View.GONE);

        Button action = new Button(this);
        action.setText(sameSigner ? "Update" : "Open F-Droid repo");
        action.setOnClickListener(v -> {
            if (sameSigner) {
                retryGateUpdate(apkName, hash, versionName);
            } else {
                openExternal(new Intent(Intent.ACTION_VIEW, Uri.parse(UPDATE_REPO_URL)));
            }
        });
        Button manual = new Button(this);
        manual.setText("Download manually");
        manual.setBackgroundColor(Color.TRANSPARENT);
        manual.setTextColor(Color.parseColor("#E5C55B"));
        manual.setOnClickListener(v -> openExternal(
                new Intent(Intent.ACTION_VIEW, Uri.parse(UPDATE_REPO_URL + apkName))));

        gate.addView(title);
        gate.addView(msg);
        gate.addView(progress);
        gate.addView(action);
        if (sameSigner) {
            gate.addView(hint);
            gate.addView(manual);
        }
        root.addView(gate, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setVisibility(View.GONE);
        updateGateView = gate;
        updateGateButton = action;
        updateGateProgress = progress;
        startGateUpdate(sameSigner, apkName, hash, versionName);
    }

    /**
     * One-tap update. The gate already decided this install cannot open the
     * desk, so the verified download and Android's installer start without a
     * separate in-app tap. The only press left is Android's own Install
     * confirmation, and Android drops even that when its silent self-update
     * conditions are met: Android 12+, this app updating itself, the install
     * permission held, a recent enough targetSdk, and the
     * UPDATE_PACKAGES_WITHOUT_USER_ACTION permission declared (which this
     * wrapper always asks for). A failed or cancelled attempt falls back to the
     * Update button for an explicit retry instead of re-opening the dialog in a
     * loop.
     */
    private void startGateUpdate(boolean sameSigner, String apkName, String hash,
                                 String versionName) {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        if (!sameSigner || gateUpdateStarted
                || versionName.equals(prefs.getString(PREF_PROMPTED_VERSION, ""))) {
            resumeRequestedUpdate();
            return;
        }
        gateUpdateStarted = true;
        showUpdateBusy();
        // startUpdateDownload() asks for the install permission when it is
        // missing, resumes an interrupted download, and remembers the request
        // so onResume can continue after the user returns from Settings.
        startUpdateDownload(apkName, hash, versionName);
    }

    /** Explicit retry after cancellation; do not reopen automatically on resume. */
    private void retryGateUpdate(String apkName, String hash, String versionName) {
        if (activeInstallSessionId >= 0) {
            try {
                getPackageManager().getPackageInstaller().abandonSession(activeInstallSessionId);
            } catch (RuntimeException ignored) { }
        }
        activeInstallSessionId = -1;
        installSessionInProgress = false;
        installRequestedSilent = false;
        installRetriedWithUserAction = false;
        pendingInstallUri = null;
        getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE).edit().remove(PREF_PROMPTED_VERSION).apply();
        showUpdateBusy();
        startUpdateDownload(apkName, hash, versionName);
    }

    private boolean wasInstallerPrompted() {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String version = prefs.getString(PREF_BLOCK_VERSION, "");
        return !version.isEmpty() && version.equals(prefs.getString(PREF_PROMPTED_VERSION, ""));
    }

    /** Remember that Android's installer has been shown for the blocked version. */
    private void markInstallerPrompted() {
        SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String version = prefs.getString(PREF_BLOCK_VERSION, "");
        if (!version.isEmpty()) {
            prefs.edit().putString(PREF_PROMPTED_VERSION, version).apply();
        }
    }

    private void showUpdateBusy() {
        if (updateGateButton != null) updateGateButton.setEnabled(false);
        if (updateGateProgress != null) updateGateProgress.setVisibility(View.VISIBLE);
    }

    private void resetUpdateGate() {
        if (updateGateButton != null) updateGateButton.setEnabled(true);
        if (updateGateProgress != null) updateGateProgress.setVisibility(View.GONE);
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

    // ------------------------------------------------------------ loading UI

    /** Shows the branded loading screen (idempotent). */
    private void showLoading() {
        if (loadingOverlay != null) {
            loadingOverlay.setVisibility(View.VISIBLE);
        }
    }

    /** Hides the branded loading screen (idempotent). */
    private void hideLoading() {
        if (loadingOverlay != null) {
            loadingOverlay.setVisibility(View.GONE);
        }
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
        if (lower.endsWith(".woff2")) return "font/woff2";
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
        // The bundled service worker must not take over this local origin: the
        // host sjpricedesk.local is virtual (resolved only by shouldInterceptRequest,
        // not DNS), so a worker's own fetch() for these URLs never reaches the
        // live-first interception above and would fall back to stale cache, fighting
        // the live-first rules. Offline behaviour is provided by the assets
        // themselves; keep /sw.js blocked so the PWA uses the live-first path.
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

    /** Create the price-alerts channel up front (idempotent) so it exists by name in the system
        notification settings before the first alert ever fires. */
    private void ensurePriceAlertChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = notificationManager();
            if (nm != null) {
                try {
                    nm.createNotificationChannel(new NotificationChannel(
                            CHANNEL_PRICE_ALERTS, getString(R.string.price_alerts_channel),
                            NotificationManager.IMPORTANCE_DEFAULT));
                } catch (Exception e) {
                    Log.w(TAG, "could not create the price-alerts notification channel", e);
                }
            }
        }
    }

    /** App-level notifications off, or the customer blocked the price-alerts channel in system
        settings. Either way nm.notify() would be swallowed without a trace. */
    private boolean notificationsBlocked() {
        NotificationManager nm = notificationManager();
        if (nm != null && !nm.areNotificationsEnabled()) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            try {
                NotificationChannel channel = nm.getNotificationChannel(CHANNEL_PRICE_ALERTS);
                if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return true;
                }
            } catch (Exception ignored) {
                // A ROM that cannot answer falls back to the app-level check above.
            }
        }
        return false;
    }

    /** "granted", "default" (never asked) or "denied". */
    private String notificationPermissionState() {
        if (!notificationsBlocked()) {
            // App notifications are on and the price-alerts channel is not blocked. Pre-API 33
            // there is no runtime dialog to wait for, so this is the end state; on 33+ the
            // runtime grant is what makes areNotificationsEnabled() true in the first place.
            return "granted";
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NATIVE, MODE_PRIVATE);
        return prefs.getBoolean("notify_asked", false) ? "denied" : "default";
    }

    private void requestNotificationPermission() {
        getSharedPreferences(PREFS_NATIVE, MODE_PRIVATE).edit().putBoolean("notify_asked", true).apply();
        ensurePriceAlertChannel();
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
    private boolean postPriceAlert(String title, String body, String tag) {
        try {
            ensurePriceAlertChannel();
            NotificationManager nm = notificationManager();
            if (nm == null) {
                Log.w(TAG, "no NotificationManager; price alert dropped");
                return false;
            }
            if (notificationsBlocked()) {
                Log.i(TAG, "notifications are blocked (app toggle or channel); price alert not posted");
                return false;
            }
            Notification.Builder builder;
            if (Build.VERSION.SDK_INT >= 26) {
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
                    .setPriority(Notification.PRIORITY_DEFAULT)
                    .build();
            // Same tag per metal: a newer alert replaces the previous one instead of stacking.
            nm.notify(tag, 0, note);
            return true;
        } catch (Exception e) {
            // Never let a notification failure escape through the JS bridge as a silent void;
            // the web side reads this boolean and tells the customer instead.
            Log.e(TAG, "could not post the price alert notification", e);
            return false;
        }
    }

    // ------------------------------------------------------------ launcher icon
    // Nine launcher entries live in the manifest (see the activity-aliases): the
    // undressed lockup plus one per season. Android has no API to repaint an icon
    // at runtime, but it can enable one alias and disable the rest, and that is
    // what the launcher draws. The choice is remembered so a normal launch never
    // touches PackageManager.
    private static final String DEFAULT_ALIAS = "LauncherDefault";
    private static final String[] SEASON_ALIASES = {
        "LauncherSanta", "LauncherNewYear", "LauncherHoli", "LauncherUtkal",
        "LauncherRaja", "LauncherTricolour", "LauncherDiya"
    };
    private static final String ICON_PREFS = "launcher-icon";

    /** Which ornament today wears — the calendar that picks the launcher icon. */
    private static String seasonKeyFor(Calendar now) {
        int month = now.get(Calendar.MONTH);
        int day = now.get(Calendar.DAY_OF_MONTH);
        if (month == Calendar.DECEMBER && day >= 1) {
            return "santa";
        }
        if (month == Calendar.JANUARY) {
            return day <= 6 ? "santa" : "newyear";
        }
        if (month == Calendar.MARCH) {
            return "holi";
        }
        if (month == Calendar.APRIL) {
            return "utkal";
        }
        if (month == Calendar.JUNE) {
            return "raja";
        }
        if (month == Calendar.AUGUST) {
            return "tricolour";
        }
        if (month == Calendar.OCTOBER || month == Calendar.NOVEMBER) {
            return "diya";
        }
        return "";
    }

    private static String aliasFor(String season) {
        if ("santa".equals(season)) {
            return "LauncherSanta";
        }
        if ("newyear".equals(season)) {
            return "LauncherNewYear";
        }
        if ("holi".equals(season)) {
            return "LauncherHoli";
        }
        if ("utkal".equals(season)) {
            return "LauncherUtkal";
        }
        if ("raja".equals(season)) {
            return "LauncherRaja";
        }
        if ("tricolour".equals(season)) {
            return "LauncherTricolour";
        }
        if ("diya".equals(season)) {
            return "LauncherDiya";
        }
        return DEFAULT_ALIAS;
    }

    /** Point the home screen at the alias dressed for today. */
    private void syncLauncherIcon() {
        try {
            String alias = aliasFor(seasonKeyFor(Calendar.getInstance()));
            SharedPreferences prefs = getSharedPreferences(ICON_PREFS, MODE_PRIVATE);
            String recorded = prefs.getString("alias", "");
            if (alias.equals(recorded) || (recorded.isEmpty() && DEFAULT_ALIAS.equals(alias))) {
                // First launch in a plain month: the default entry is already the
                // one enabled in the manifest, so there is nothing to switch.
                prefs.edit().putString("alias", alias).apply();
                return;
            }
            PackageManager pm = getPackageManager();
            // Enable the new alias first, so no launcher ever sees an app with no icon.
            pm.setComponentEnabledSetting(new ComponentName(this, getPackageName() + "." + alias),
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            pm.setComponentEnabledSetting(new ComponentName(this, getPackageName() + "." + DEFAULT_ALIAS),
                    alias.equals(DEFAULT_ALIAS)
                            ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                            : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP);
            for (String other : SEASON_ALIASES) {
                if (other.equals(alias)) {
                    continue;
                }
                pm.setComponentEnabledSetting(new ComponentName(this, getPackageName() + "." + other),
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
            prefs.edit().putString("alias", alias).apply();
        } catch (Exception ignored) {
            // A launcher that refuses the switch simply keeps yesterday's icon.
        }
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
            return postPriceAlert(title == null ? "" : title, body == null ? "" : body, safeTag);
        }

        @JavascriptInterface
        public boolean shareText(String title, String text) {
            if (text == null || text.trim().isEmpty()) {
                return false;
            }
            final String safeTitle = title == null ? "" : title;
            final String safeText = text;
            runOnUiThread(() -> {
                if (!isLocalPage()) {
                    return;
                }
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, safeText);
                if (!safeTitle.isEmpty()) {
                    send.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                }
                openExternal(Intent.createChooser(
                        send, safeTitle.isEmpty() ? getString(R.string.app_name) : safeTitle));
            });
            return true;
        }
    }

    // --------------------------------------------------------------- clients

    private class ShellClient extends WebViewClient {

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (url != null && url.startsWith("https://" + LOCAL_HOST)) {
                showLoading();
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (url != null && url.startsWith("https://" + LOCAL_HOST)) {
                hideLoading();
            }
        }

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
                // Never leave the loading screen up over the fallback page.
                hideLoading();
                showOfflineFallback();
            }
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            if (failingUrl != null && failingUrl.startsWith("https://" + LOCAL_HOST)) {
                hideLoading();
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
