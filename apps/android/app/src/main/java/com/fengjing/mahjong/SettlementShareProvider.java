package com.fengjing.mahjong;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

public final class SettlementShareProvider extends ContentProvider {
    private static final String SHARE_DIRECTORY = "settlement-share";

    static Uri save(Context context, byte[] png) throws IOException {
        File directory = new File(context.getCacheDir(), SHARE_DIRECTORY);
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IOException("Cannot create settlement share cache");
        }
        File[] cached = directory.listFiles();
        if (cached != null) {
            long cutoff = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1);
            for (File file : cached) {
                if (file.lastModified() < cutoff) file.delete();
            }
        }

        File file = new File(directory, UUID.randomUUID() + ".png");
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(png);
        }
        return new Uri.Builder()
            .scheme("content")
            .authority(context.getPackageName() + "." + SHARE_DIRECTORY)
            .appendPath(file.getName())
            .build();
    }

    private File resolve(Uri uri) {
        List<String> segments = uri.getPathSegments();
        if (segments.size() != 1 || !segments.get(0).matches("[0-9a-f-]{36}\\.png")) {
            throw new IllegalArgumentException("Invalid settlement image");
        }
        return new File(new File(getContext().getCacheDir(), SHARE_DIRECTORY), segments.get(0));
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public String getType(Uri uri) {
        resolve(uri);
        return "image/png";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("Settlement images are read-only");
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file = resolve(uri);
        String[] columns = projection == null
            ? new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }
            : projection;
        MatrixCursor cursor = new MatrixCursor(columns, 1);
        if (file.isFile()) {
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add("枫泾麻将结算.png");
                else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                else row.add(null);
            }
        }
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException();
    }
}
