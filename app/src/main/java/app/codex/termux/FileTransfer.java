package app.codex.termux;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import java.io.ByteArrayOutputStream;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Streams provider URIs to the embedded bridge and generated files to Android. */
public final class FileTransfer {
    public interface Host {
        HttpURLConnection connection(String route) throws Exception;
        void event(String name, JSONObject data);
        void error(String message);
    }
    private static final int PICK_FILES = 130, PICK_IMAGES = 131, PICK_TREE = 132, SAVE_FILE = 133;
    private static final long MAX_FILE = 512L * 1024 * 1024;
    private final Activity activity;
    private final Host host;
    private final ExecutorService transfers = Executors.newSingleThreadExecutor();
    private boolean attachUploads = true;
    private JSONObject pendingSave;

    public FileTransfer(Activity activity, Host host) { this.activity = activity; this.host = host; }
    private void emit(String name, JSONObject data) { host.event(name, data); }
    private void progress(String name, int index, int count, long bytes, long total, String stage) {
        try { emit("transferProgress", new JSONObject().put("name", name).put("index", index).put("count", count)
            .put("bytes", bytes).put("total", total).put("stage", stage)); } catch (Exception ignored) {}
    }
    public void pick(boolean images, boolean attach) {
        attachUploads = attach;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(images ? "image/*" : "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        activity.startActivityForResult(intent, images ? PICK_IMAGES : PICK_FILES);
    }
    public void pickDirectory() {
        activity.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), PICK_TREE);
    }
    public void saveState(Bundle state) { if (pendingSave != null) state.putString("pendingFileSave", pendingSave.toString()); state.putBoolean("attachUploads", attachUploads); }
    public void restoreState(Bundle state) {
        if (state == null) return;
        attachUploads = state.getBoolean("attachUploads", true);
        try { if (state.getString("pendingFileSave") != null) pendingSave = new JSONObject(state.getString("pendingFileSave")); } catch (Exception ignored) {}
    }
    public boolean result(int requestCode, int resultCode, Intent data) {
        if (requestCode == SAVE_FILE) {
            JSONObject file = pendingSave; pendingSave = null;
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null && file != null) {
                Uri target = data.getData(); transfers.execute(() -> saveToUri(file, target, false));
            }
            return true;
        }
        if (requestCode == PICK_TREE) {
            if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return true;
            Uri uri = data.getData();
            try {
                activity.getContentResolver().takePersistableUriPermission(uri, data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
                String id = DocumentsContract.getTreeDocumentId(uri), direct = null;
                if ("com.android.externalstorage.documents".equals(uri.getAuthority())) {
                    int separator = id.indexOf(':');
                    if (separator >= 0) {
                        String volume = id.substring(0, separator), relative = id.substring(separator + 1);
                        if (!relative.contains("..") && !relative.startsWith("/")) direct = ("primary".equalsIgnoreCase(volume) ? "/storage/emulated/0" : "/storage/" + volume) + (relative.isEmpty() ? "" : "/" + relative);
                    }
                }
                if (direct == null) host.error("此目录提供方没有可直接访问的本机路径。可通过文件上传导入其文件，或用「浏览设备目录」选择本机目录。");
                else emit("directoryPicked", new JSONObject().put("path", direct));
            } catch (Exception error) { host.error("目录授权失败：" + error.getMessage()); }
            return true;
        }
        if (requestCode != PICK_FILES && requestCode != PICK_IMAGES) return false;
        if (resultCode != Activity.RESULT_OK || data == null) return true;
        LinkedHashSet<Uri> selected = new LinkedHashSet<>();
        if (data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) selected.add(data.getClipData().getItemAt(i).getUri());
        if (data.getData() != null) selected.add(data.getData());
        final boolean attach = attachUploads;
        ArrayList<Uri> uris = new ArrayList<>(selected);
        if (uris.size() > 40) { host.error("一次最多选择 40 个文件，请分批上传。"); return true; }
        if (uris.isEmpty()) return true;
        progress("准备文件", 1, uris.size(), 0, -1, "upload");
        transfers.execute(() -> {
            int success = 0;
            for (int i = 0; i < uris.size(); i++) {
                try { upload(uris.get(i), attach, i + 1, uris.size()); success++; }
                catch (Exception error) { host.error("文件上传失败：" + error.getMessage()); }
            }
            try { emit("transferComplete", new JSONObject().put("success", success).put("count", uris.size()).put("attach", attach)); } catch (Exception ignored) {}
        });
        return true;
    }
    private void upload(Uri uri, boolean attach, int index, int count) throws Exception {
        String name = "file", mime = activity.getContentResolver().getType(uri); long size = -1;
        try (Cursor cursor = activity.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) { if (!cursor.isNull(0)) name = cursor.getString(0); if (!cursor.isNull(1)) size = cursor.getLong(1); }
        }
        if (size > MAX_FILE) throw new Exception(name + " 超过 512 MB");
        String route = new Uri.Builder().path("/upload").appendQueryParameter("name", name).appendQueryParameter("mime", mime == null ? "application/octet-stream" : mime).build().toString();
        HttpURLConnection connection = host.connection(route);
        connection.setRequestMethod("POST"); connection.setDoOutput(true); connection.setReadTimeout(60000);
        connection.setRequestProperty("Content-Type", "application/octet-stream"); connection.setChunkedStreamingMode(65536);
        long bytes = 0, lastProgress = 0; progress(name, index, count, 0, size, "upload");
        try {
            try (InputStream input = activity.getContentResolver().openInputStream(uri); OutputStream output = connection.getOutputStream()) {
                if (input == null) throw new Exception("无法打开所选文件");
                byte[] buffer = new byte[65536]; int read;
                while ((read = input.read(buffer)) != -1) {
                    bytes += read; if (bytes > MAX_FILE) throw new Exception("文件超过 512 MB");
                    output.write(buffer, 0, read);
                    if (System.currentTimeMillis() - lastProgress > 300) { lastProgress = System.currentTimeMillis(); progress(name, index, count, bytes, size, "upload"); }
                }
            }
            progress(name, index, count, bytes, size, "extract");
            JSONObject result = responseJson(connection);
            emit("fileUploaded", new JSONObject().put("attachment", result).put("attach", attach));
        } finally { connection.disconnect(); }
    }
    public void export(String filename, boolean saveAs) {
        transfers.execute(() -> {
            try {
                HttpURLConnection connection = host.connection(new Uri.Builder().path("/file/info").appendQueryParameter("path", filename).build().toString());
                JSONObject file;
                try { file = responseJson(connection); } finally { connection.disconnect(); }
                if (!saveAs && Build.VERSION.SDK_INT >= 29) {
                    try {
                        ContentValues values = new ContentValues(); values.put(MediaStore.MediaColumns.DISPLAY_NAME, file.getString("name"));
                        values.put(MediaStore.MediaColumns.MIME_TYPE, file.getString("mime"));
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/CodexTermux");
                        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                        Uri target = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (target == null) throw new Exception("无法创建下载文件");
                        saveToUri(file, target, true);
                    } catch (Exception unavailable) { chooseDestination(file); }
                } else chooseDestination(file);
            } catch (Exception error) { host.error("准备下载失败：" + error.getMessage()); }
        });
    }
    public void exportText(String filename, String content) {
        transfers.execute(() -> {
            try {
                String safeName = filename == null ? "codex-session.md" : filename.replace('/', '_').replace('\\', '_').replaceAll("\\p{Cntrl}", "_");
                JSONObject file = new JSONObject().put("name", safeName).put("mime", "text/markdown").put("content", content == null ? "" : content);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues(); values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, "text/markdown");
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/CodexTermux");
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri target = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (target == null) throw new Exception("无法创建下载文件");
                    saveToUri(file, target, true);
                } else chooseDestination(file);
            } catch (Exception error) { host.error("导出会话失败：" + error.getMessage()); }
        });
    }
    private void chooseDestination(JSONObject file) {
        activity.runOnUiThread(() -> {
            if (pendingSave != null) { host.error("请先完成上一个另存为操作"); return; }
            pendingSave = file;
            try { activity.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(file.optString("mime", "application/octet-stream")).putExtra(Intent.EXTRA_TITLE, file.optString("name", "file")), SAVE_FILE); }
            catch (Exception e) { pendingSave = null; host.error("无法打开保存位置选择器：" + e.getMessage()); }
        });
    }
    private void saveToUri(JSONObject file, Uri target, boolean mediaStore) {
        boolean success = false; HttpURLConnection connection = null;
        String name = file.optString("name", "file");
        try {
            long expected, count = 0, last = 0;
            byte[] textContent = file.has("content") ? file.getString("content").getBytes(StandardCharsets.UTF_8) : null;
            if (textContent != null) expected = textContent.length;
            else {
                connection = host.connection(new Uri.Builder().path("/download").appendQueryParameter("path", file.getString("path")).build().toString());
                connection.setReadTimeout(60000);
                if (connection.getResponseCode() >= 400) { responseJson(connection); throw new Exception("文件不可下载"); }
                expected = connection.getContentLengthLong();
            }
            progress(name, 1, 1, 0, expected, "download");
            try (InputStream input = textContent == null ? connection.getInputStream() : new ByteArrayInputStream(textContent); OutputStream output = activity.getContentResolver().openOutputStream(target, "wt")) {
                if (output == null) throw new Exception("无法写入目标位置");
                byte[] buffer = new byte[65536]; int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read); count += read;
                    if (System.currentTimeMillis() - last > 300) { last = System.currentTimeMillis(); progress(name, 1, 1, count, expected, "download"); }
                }
            }
            if (expected >= 0 && count != expected) throw new Exception("文件传输不完整");
            if (mediaStore && Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues(); values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                activity.getContentResolver().update(target, values, null, null);
            }
            success = true;
            emit("fileDownloaded", new JSONObject().put("name", name).put("uri", target.toString()).put("location", mediaStore ? "Download/CodexTermux" : "所选位置").put("size", count));
        } catch (Exception error) { host.error("文件下载失败：" + error.getMessage()); }
        finally {
            if (connection != null) connection.disconnect();
            if (!success) {
                try { if (mediaStore) activity.getContentResolver().delete(target, null, null); else DocumentsContract.deleteDocument(activity.getContentResolver(), target); } catch (Exception ignored) {}
                try { emit("transferComplete", new JSONObject().put("success", 0).put("count", 1)); } catch (Exception ignored) {}
            }
        }
    }
    private JSONObject responseJson(HttpURLConnection connection) throws Exception {
        int code = connection.getResponseCode(); ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = code >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
            if (input == null) throw new Exception("本地服务没有返回内容");
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) { if (bytes.size() + count > 2 * 1024 * 1024) throw new Exception("服务响应过大"); bytes.write(buffer, 0, count); }
        }
        JSONObject value = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        if (code >= 400) throw new Exception(value.optString("error", "请求失败 " + code));
        return value;
    }
    public void close() { transfers.shutdownNow(); }
}
