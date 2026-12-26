package io.github.satyanarayanjewellery.pricedesk.admin;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;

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
 * <p>The provider is not exported, answers only read requests for files
 * directly inside the app-private Downloads folder, and exposes nothing else.
 * Framework APIs only, like the rest of the wrapper — no AndroidX FileProvider.
 */
public class UpdateApkProvider extends ContentProvider {

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) {
            throw new FileNotFoundException("read-only: " + uri);
        }
        String name = uri.getLastPathSegment();
        File dir = getContext() == null ? null
                : getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (name == null || dir == null || name.contains("/") || name.contains("..")
                || !name.endsWith(".apk")) {
            throw new FileNotFoundException("not an update APK: " + uri);
        }
        File file = new File(dir, name);
        if (!file.isFile()) {
            throw new FileNotFoundException("missing: " + name);
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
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
