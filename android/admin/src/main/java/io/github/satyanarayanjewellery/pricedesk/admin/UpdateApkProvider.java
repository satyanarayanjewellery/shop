package io.github.satyanarayanjewellery.pricedesk.admin;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.List;

/**
 * Serves this app's own verified update APK to the system installer.
 *
 * <p>Fallback only: PackageInstaller sessions are the normal path (see
 * {@code MainActivity.installDownloadedApk}). When an OEM firmware refuses
 * sessions — or never surfaces the user-action confirm screen — the updater
 * falls back to a classic {@code ACTION_VIEW} install intent. That intent
 * cannot carry a {@code file://} Uri on Android 7+ (FileUriExposedException),
 * and DownloadManager hands this updater a file path on some builds, so the
 * APK is exposed here as a granted, read-only {@code content://} Uri instead.
 *
 * <p>The provider is not exported, answers only read requests for this app's
 * APKs in the private Downloads folder or the verified update cache, and
 * exposes nothing else. Framework APIs only — no AndroidX FileProvider.
 */
public class UpdateApkProvider extends ContentProvider {

    private static final String APK_NAME_PATTERN =
            "^sj-price-desk-admin-[0-9]+\\.[0-9]+\\.[0-9]+(?:[- ]\\(?[0-9]+\\)?)?\\.apk$";

    @Override
    public boolean onCreate() {
        return true;
    }

    private File apkFile(Uri uri) {
        if (uri == null || getContext() == null) return null;
        List<String> parts = uri.getPathSegments();
        if (parts.size() != 1 && !(parts.size() == 2 && "cache".equals(parts.get(0)))) return null;
        String name = parts.get(parts.size() - 1);
        if (name.contains("/") || name.contains("..") || !name.matches(APK_NAME_PATTERN)) return null;
        File dir = parts.size() == 2
                ? new File(getContext().getCacheDir(), "update-apk")
                : getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) return null;
        File file = new File(dir, name);
        return file.isFile() ? file : null;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) {
            throw new FileNotFoundException("read-only: " + uri);
        }
        File file = apkFile(uri);
        if (file == null) throw new FileNotFoundException("not an update APK: " + uri);
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return apkFile(uri) != null ? "application/vnd.android.package-archive" : null;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
