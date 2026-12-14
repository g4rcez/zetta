package app.zettabot.shell;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * What another app shared to Zetta and has not been sent yet. The share arrives as an intent; its text and files are copied into the
 * app's own folder, because the other app's permission to read them ends with the intent. There is one slot: a new share replaces the
 * one before it.
 *
 * The folder holds {@code item.json} ({@code { "id", "text", "files": [{ "name", "type", "size", "stored" }] }}) and one file per entry.
 */
final class ShareInbox {

    static final int MAX_FILES = 10;
    static final long MAX_FILE_BYTES = 25L * 1024 * 1024;
    private static final int MAX_TEXT = 20_000;

    private final File folder;
    private final ContentResolver resolver;

    ShareInbox(Context context) {
        folder = new File(context.getFilesDir(), "share");
        resolver = context.getContentResolver();
    }

    static boolean isShare(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    /** Copies what the intent shares. False when it carried nothing this app can keep. */
    @SuppressWarnings("deprecation")
    boolean receive(Intent intent) {
        try {
            discard();
            if (!folder.mkdirs()) return false;
            List<Uri> streams = new ArrayList<>();
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                List<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) streams.addAll(many);
            } else {
                Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) streams.add(one);
            }
            JSONArray files = new JSONArray();
            for (Uri uri : streams) {
                if (files.length() >= MAX_FILES) break;
                // Only what another app hands over: never a path into this app's own files.
                if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) continue;
                JSONObject file = copy(uri, "f" + files.length());
                if (file != null) files.put(file);
            }
            CharSequence words = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            String text = words == null ? "" : words.toString();
            if (subject != null && !subject.isEmpty() && !text.contains(subject)) text = text.isEmpty() ? subject : subject + "\n" + text;
            if (text.length() > MAX_TEXT) text = text.substring(0, MAX_TEXT);
            if (text.isEmpty() && files.length() == 0) {
                discard();
                return false;
            }
            JSONObject item = new JSONObject().put("id", UUID.randomUUID().toString()).put("text", text).put("files", files);
            Files.write(new File(folder, "item.json").toPath(), item.toString().getBytes(StandardCharsets.UTF_8));
            return true;
        } catch (Exception e) {
            discard();
            return false;
        }
    }

    private JSONObject copy(Uri uri, String stored) {
        File target = new File(folder, stored);
        try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(target)) {
            if (in == null) return null;
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_FILE_BYTES) {
                    out.close();
                    target.delete();
                    return null;
                }
                out.write(buffer, 0, read);
            }
            String type = resolver.getType(uri);
            return new JSONObject()
                .put("name", nameOf(uri, stored))
                .put("type", type == null ? "application/octet-stream" : type)
                .put("size", total)
                .put("stored", stored);
        } catch (Exception e) {
            target.delete();
            return null;
        }
    }

    private String nameOf(Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && !name.isEmpty()) return name.length() > 200 ? name.substring(0, 200) : name;
            }
        } catch (Exception ignored) {
            // The other app does not say: the last part of the address will do.
        }
        String last = uri.getLastPathSegment();
        return last == null || last.isEmpty() ? fallback : last;
    }

    /** The stored item as written, or null when nothing waits. */
    private JSONObject read() {
        try {
            File file = new File(folder, "item.json");
            if (!file.isFile()) return null;
            JSONObject item = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            return item.optString("id").isEmpty() ? null : item;
        } catch (Exception e) {
            return null;
        }
    }

    String pendingId() {
        JSONObject item = read();
        return item == null ? null : item.optString("id");
    }

    /** What a page is told: never where the files are kept. Null when nothing waits. */
    JSONObject summary() {
        try {
            JSONObject item = read();
            if (item == null) return null;
            JSONArray files = new JSONArray();
            JSONArray stored = item.optJSONArray("files");
            for (int i = 0; stored != null && i < stored.length() && i < MAX_FILES; i++) {
                JSONObject row = stored.getJSONObject(i);
                files.put(new JSONObject().put("name", row.optString("name")).put("type", row.optString("type")).put("size", row.optLong("size")));
            }
            return new JSONObject().put("id", item.getString("id")).put("text", item.optString("text")).put("files", files);
        } catch (Exception e) {
            return null;
        }
    }

    /** One file of the waiting share in base64, or null when it is gone or is not part of the share with this id. */
    String data(String id, int index) {
        try {
            JSONObject item = read();
            if (item == null || !item.getString("id").equals(id)) return null;
            JSONArray files = item.optJSONArray("files");
            if (files == null || index < 0 || index >= files.length() || index >= MAX_FILES) return null;
            String stored = files.getJSONObject(index).optString("stored");
            // `stored` is a name written by `receive`; anything that could leave the folder is not one of ours.
            if (!stored.matches("f\\d{1,2}")) return null;
            File file = new File(folder, stored);
            if (!file.isFile() || file.length() > MAX_FILE_BYTES) return null;
            return Base64.encodeToString(Files.readAllBytes(file.toPath()), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    void discard() {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) file.delete();
        folder.delete();
    }
}
