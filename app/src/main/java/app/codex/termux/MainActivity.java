package app.codex.termux;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.app.NotificationManager;
import android.app.admin.DevicePolicyManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.lang.ref.WeakReference;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final int BRIDGE_REVISION = 10;
    private static final int REQUEST_STORAGE = 41;
    private static final int REQUEST_LOCK = 42;
    private static WeakReference<MainActivity> foreground=new WeakReference<>(null);
    private final ExecutorService workers = Executors.newFixedThreadPool(6);
    private WebView web;
    private FileTransfer fileTransfer;
    private String token;
    private int port;
    private boolean alive = true;
    private boolean resumed;
    private FrameLayout root,darkView;
    private TextView darkStatus;
    private float normalBrightness;
    private int normalUi,normalStatusColor,normalNavigationColor;
    private String pendingScreenOption;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if(state!=null)pendingScreenOption=state.getString("pendingScreenOption");
        SharedPreferences preferences = getSharedPreferences("connection", MODE_PRIVATE);
        token = preferences.getString("token", null);
        port = preferences.getInt("port", 0);
        if (token == null || port == 0 || preferences.getInt("bridgeRevision", 0) != BRIDGE_REVISION) {
            byte[] bytes = new byte[32]; new SecureRandom().nextBytes(bytes);
            StringBuilder text = new StringBuilder();
            for (byte b : bytes) text.append(String.format("%02x", b & 255));
            token = text.toString();
            int previousPort = port;
            do { port = 19000 + new SecureRandom().nextInt(1000); } while (port == previousPort);
            preferences.edit().putString("token", token).putInt("port", port).putInt("bridgeRevision", BRIDGE_REVISION).apply();
        }
        web = new WebView(this);
        web.setBackgroundColor(0xff0b1118);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setTextZoom(100);
        web.addJavascriptInterface(new NativeBridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                openUrl(request.getUrl().toString()); return true;
            }
            @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equals(uri.getScheme()) || !"app.codex.local".equals(uri.getHost()))
                    return new android.webkit.WebResourceResponse("text/plain", "UTF-8", new java.io.ByteArrayInputStream(new byte[0]));
                String filename = uri.getPath();
                if (filename == null || filename.contains("..")) return null;
                if (filename.equals("/")) filename = "/index.html";
                String mime = filename.endsWith(".js") ? "application/javascript" : filename.endsWith(".css") ? "text/css" : "text/html";
                try { return new android.webkit.WebResourceResponse(mime, "UTF-8", getAssets().open(filename.substring(1))); }
                catch (Exception error) { return new android.webkit.WebResourceResponse("text/plain", "UTF-8", new java.io.ByteArrayInputStream(new byte[0])); }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("确定", (d,w) -> result.confirm())
                    .setOnCancelListener(d -> result.cancel()).show(); return true;
            }
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("确定", (d,w) -> result.confirm())
                    .setNegativeButton("取消", (d,w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).show(); return true;
            }
        });
        root=new FrameLayout(this);root.addView(web,new FrameLayout.LayoutParams(-1,-1));setContentView(root);
        fileTransfer = new FileTransfer(this, new FileTransfer.Host() {
            public HttpURLConnection connection(String route) throws Exception {
                HttpURLConnection connection = (HttpURLConnection)new URL("http://127.0.0.1:" + port + route).openConnection();
                connection.setConnectTimeout(4000); connection.setReadTimeout(30000); connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Authorization", "Bearer " + token); return connection;
            }
            public void event(String name, JSONObject data) { notifyEvent(name, data); }
            public void error(String message) { MainActivity.this.error(message); }
        });
        fileTransfer.restoreState(state);
        web.loadUrl("https://app.codex.local/index.html");
    }

    private void evaluate(String script) { runOnUiThread(() -> { if (alive) web.evaluateJavascript(script, null); }); }
    private void notifyEvent(String name, JSONObject data) { evaluate("window.nativeEvent&&window.nativeEvent(" + JSONObject.quote(name) + "," + data + ")"); }
    private void error(String message) {
        try { notifyEvent("error", new JSONObject().put("message", message)); } catch (Exception ignored) {}
    }
    private void startCore() {
        try {
            getSharedPreferences("runtime", MODE_PRIVATE).edit().putString("status", "正在启动内置核心…").apply();
            startForegroundService(new Intent(this, RuntimeService.class));
        } catch (Exception e) { error("启动失败：" + e.getMessage()); }
    }
    private void storagePermissions() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
            } else requestPermissions(new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQUEST_STORAGE);
        } catch (Exception e) {
            try { startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }
            catch (Exception unavailable) { error("无法打开文件访问设置"); }
        }
    }
    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode == REQUEST_STORAGE && (grants.length == 0 || grants[0] != PackageManager.PERMISSION_GRANTED)) error("未授予共享存储权限；仍可通过文件选择器上传或另存为。");
    }
    private void openUrl(String url) {
        runOnUiThread(() -> {
            try {
                Uri uri = Uri.parse(url);
                if ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception e) { error("无法打开链接"); }
        });
    }
    private JSONObject presentationSettings() throws Exception {
        SharedPreferences prefs=getSharedPreferences("presentation",MODE_PRIVATE);
        JSONObject result=new JSONObject().put("overlayEnabled",prefs.getBoolean("overlay",false))
            .put("overlayPermission",android.provider.Settings.canDrawOverlays(this))
            .put("completionSound",prefs.getBoolean("completionSound",true))
            .put("capsuleFixed",prefs.getBoolean("capsuleFixed",true))
            .put("nativeCapsule",prefs.getBoolean("nativeCapsule",true))
            .put("keepScreenOn",prefs.getBoolean("keepScreenOn",false))
            .put("autoLock",prefs.getBoolean("autoLock",false))
            .put("darkStandby",prefs.getBoolean("darkStandby",false))
            .put("lockPermission",LockAdminReceiver.isActive(this))
            .put("screenMessage",prefs.getString("screenMessage",""))
            .put("notificationsEnabled",((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).areNotificationsEnabled());
        NativeTaskNotification.describe(this,result);return result;
    }
    private void presentationChanged(){try{notifyEvent("presentation",presentationSettings());RuntimeService.refreshPresentation();}catch(Exception e){error(e.getMessage());}}
    void refreshPresentationSettings(){if(alive)presentationChanged();}
    private void refreshNativeNotificationSupport(){workers.execute(()->{NativeTaskNotification.refresh(this);runOnUiThread(()->{if(alive)presentationChanged();});});}
    static MainActivity foregroundActivity(){return foreground.get();}
    @Override protected void onResume(){super.onResume();RuntimeService.userInteraction();resumed=true;foreground=new WeakReference<>(this);RuntimeService.attachActivity(this);if(web!=null){presentationChanged();refreshNativeNotificationSupport();}}
    @Override public void onUserInteraction(){super.onUserInteraction();RuntimeService.userInteraction();}
    @Override protected void onPause(){resumed=false;RuntimeService.detachActivity(this);applyTaskScreen(false,false,"");if(foreground.get()==this)foreground.clear();super.onPause();}
    private void setScreenOption(String option,boolean enabled){
        if(!java.util.Arrays.asList("keepScreenOn","autoLock","darkStandby","capsuleFixed","nativeCapsule").contains(option))return;
        if(enabled&&("autoLock".equals(option)||"darkStandby".equals(option))&&!LockAdminReceiver.isActive(this)){
            pendingScreenOption=option;requestLockPermission();presentationChanged();return;
        }
        getSharedPreferences("presentation",MODE_PRIVATE).edit().putBoolean(option,enabled).remove("screenMessage").apply();presentationChanged();
    }
    private void requestLockPermission(){
        if(LockAdminReceiver.isActive(this)){presentationChanged();return;}
        try{startActivityForResult(new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
            .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN,LockAdminReceiver.component(this))
            .putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,getString(R.string.lock_admin_description)),REQUEST_LOCK);}
        catch(Exception unavailable){pendingScreenOption=null;error("此系统未提供任务后锁屏授权入口，常亮功能仍可单独使用。");}
    }
    private void revokeLockPermission(){
        pendingScreenOption=null;
        getSharedPreferences("presentation",MODE_PRIVATE).edit().putBoolean("autoLock",false).putBoolean("darkStandby",false).remove("screenMessage").apply();
        RuntimeService.refreshPresentation();
        try{((DevicePolicyManager)getSystemService(DEVICE_POLICY_SERVICE)).removeActiveAdmin(LockAdminReceiver.component(this));}
        catch(RuntimeException unavailable){error("请在系统设备管理应用设置中撤销 Codex-mobile 的锁屏权限。");}
        presentationChanged();
    }
    void applyTaskScreen(boolean keepOn,boolean dark,String stage){
        if(!alive)return;
        if(resumed&&keepOn)getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(!resumed||!dark){hideDarkStandby();return;}
        if(darkView==null){
            normalBrightness=getWindow().getAttributes().screenBrightness;normalUi=getWindow().getDecorView().getSystemUiVisibility();normalStatusColor=getWindow().getStatusBarColor();normalNavigationColor=getWindow().getNavigationBarColor();
            darkView=new FrameLayout(this);darkView.setBackgroundColor(Color.BLACK);darkView.setClickable(true);darkView.setFocusableInTouchMode(true);
            LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setGravity(Gravity.CENTER);panel.setPadding(32,32,32,32);
            TextView title=new TextView(this);title.setText("Codex-mobile · 暗屏挂机");title.setTextSize(16);title.setTextColor(0xff52615b);title.setGravity(Gravity.CENTER);panel.addView(title);
            darkStatus=new TextView(this);darkStatus.setTextSize(13);darkStatus.setTextColor(0xff444b48);darkStatus.setGravity(Gravity.CENTER);darkStatus.setPadding(0,28,0,28);panel.addView(darkStatus);
            TextView exit=new TextView(this);exit.setText("长按此处退出本轮暗屏");exit.setTextSize(14);exit.setTextColor(0xff737c77);exit.setGravity(Gravity.CENTER);exit.setPadding(32,36,32,36);exit.setContentDescription("长按退出本轮暗屏挂机，任务继续运行");
            exit.setOnLongClickListener(view->{RuntimeService.dismissDarkStandby();hideDarkStandby();Toast.makeText(this,"本轮已退出暗屏挂机，任务继续执行",Toast.LENGTH_SHORT).show();return true;});panel.addView(exit);
            TextView hint=new TextView(this);hint.setText("屏幕保持低亮 · 任务结束后等到系统熄屏时间再锁\n手动停止不锁屏 · 电源键可随时锁屏");hint.setTextSize(12);hint.setTextColor(0xff3e4541);hint.setGravity(Gravity.CENTER);panel.addView(hint);
            darkView.addView(panel,new FrameLayout.LayoutParams(-1,-2,Gravity.CENTER));root.addView(darkView,new FrameLayout.LayoutParams(-1,-1));darkView.requestFocus();
            ((InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(web.getWindowToken(),0);
            WindowManager.LayoutParams attributes=getWindow().getAttributes();attributes.screenBrightness=0.01f;getWindow().setAttributes(attributes);getWindow().setStatusBarColor(Color.BLACK);getWindow().setNavigationBarColor(Color.BLACK);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY|View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
        darkStatus.setText(stage);
    }
    private void hideDarkStandby(){
        if(darkView==null)return;
        root.removeView(darkView);darkView=null;darkStatus=null;
        WindowManager.LayoutParams attributes=getWindow().getAttributes();attributes.screenBrightness=normalBrightness;getWindow().setAttributes(attributes);
        getWindow().setStatusBarColor(normalStatusColor);getWindow().setNavigationBarColor(normalNavigationColor);getWindow().getDecorView().setSystemUiVisibility(normalUi);
    }
    private static byte[] readAll(InputStream in, int max) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[16384]; int count;
        while ((count = in.read(buffer)) != -1) { if (out.size() + count > max) throw new Exception("内容超过大小限制"); out.write(buffer, 0, count); }
        return out.toByteArray();
    }

    public class NativeBridge {
        @JavascriptInterface public void userInteraction(){RuntimeService.userInteraction();}
        @JavascriptInterface public String presentationSettings(){try{return MainActivity.this.presentationSettings().toString();}catch(Exception e){return "{}";}}
        @JavascriptInterface public void setOverlayEnabled(boolean enabled){runOnUiThread(()->{
            getSharedPreferences("presentation",MODE_PRIVATE).edit().putBoolean("overlay",enabled).apply();
            if(enabled&&!android.provider.Settings.canDrawOverlays(MainActivity.this))try{startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:"+getPackageName())));}catch(Exception e){error("请在系统设置中允许 Codex-mobile 显示在其他应用上层");}
            presentationChanged();
        });}
        @JavascriptInterface public void setCompletionSound(boolean enabled){runOnUiThread(()->{getSharedPreferences("presentation",MODE_PRIVATE).edit().putBoolean("completionSound",enabled).apply();presentationChanged();});}
        @JavascriptInterface public void setScreenOption(String option,boolean enabled){runOnUiThread(()->MainActivity.this.setScreenOption(option,enabled));}
        @JavascriptInterface public void requestLockPermission(){runOnUiThread(MainActivity.this::requestLockPermission);}
        @JavascriptInterface public void revokeLockPermission(){runOnUiThread(MainActivity.this::revokeLockPermission);}
        @JavascriptInterface public void notificationSettings(){runOnUiThread(()->{try{startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));}catch(Exception e){error("无法打开系统通知设置");}});}
        @JavascriptInterface public void nativeNotificationSettings(){runOnUiThread(()->{try{NativeTaskNotification.openSettings(MainActivity.this);}catch(RuntimeException unavailable){error("无法打开系统通知设置");}});}
        @JavascriptInterface public String deviceInfo() {
            try { return new JSONObject().put("standalone", true).put("version", "2.5.1").put("android", Build.VERSION.RELEASE)
                .put("status", getSharedPreferences("runtime", MODE_PRIVATE).getString("status", "等待启动"))
                .put("storage", Build.VERSION.SDK_INT >= 30 ? android.os.Environment.isExternalStorageManager() : checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED).toString(); }
            catch (Exception e) { return "{}"; }
        }
        @JavascriptInterface public void startCore() { runOnUiThread(MainActivity.this::startCore); }
        @JavascriptInterface public void request(String id, String method, String route, String body) {
            if (!("GET".equals(method) || "POST".equals(method)) || !route.startsWith("/") || route.startsWith("//") || route.contains("\r") || route.contains("\n")) return;
            workers.execute(() -> {
                HttpURLConnection connection = null;
                int status = 503; String response;
                try {
                    connection = (HttpURLConnection)new URL("http://127.0.0.1:" + port + route).openConnection();
                    connection.setRequestMethod(method); connection.setConnectTimeout(2500);
                    connection.setReadTimeout(route.startsWith("/rpc") ? 95000 : 28000);
                    connection.setInstanceFollowRedirects(false);
                    connection.setRequestProperty("Authorization", "Bearer " + token);
                    if ("POST".equals(method)) {
                        connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "application/json");
                        try (OutputStream out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
                    }
                    status = connection.getResponseCode();
                    try (InputStream in = status < 400 ? connection.getInputStream() : connection.getErrorStream()) {
                        response = new String(readAll(in, 28 * 1024 * 1024), StandardCharsets.UTF_8);
                    }
                } catch (Exception e) {
                    try { response = new JSONObject().put("error", "本地服务未连接：" + e.getMessage()).toString(); }
                    catch (Exception ignored) { response = "{}"; }
                } finally { if (connection != null) connection.disconnect(); }
                evaluate("window.nativeResponse&&window.nativeResponse(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(response) + ")");
            });
        }
        @JavascriptInterface public void copy(String text) {
            runOnUiThread(() -> {
                ((ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Codex-mobile", text));
                Toast.makeText(MainActivity.this, "已复制", Toast.LENGTH_SHORT).show();
            });
        }
        @JavascriptInterface public void openUrl(String url) { MainActivity.this.openUrl(url); }
        @JavascriptInterface public void pickImage() {
            runOnUiThread(() -> fileTransfer.pick(true, true));
        }
        @JavascriptInterface public void pickFiles(boolean attach) { runOnUiThread(() -> fileTransfer.pick(false, attach)); }
        @JavascriptInterface public void pickDirectory() { runOnUiThread(() -> fileTransfer.pickDirectory()); }
        @JavascriptInterface public void downloadFile(String path, boolean saveAs) { fileTransfer.export(path, saveAs); }
        @JavascriptInterface public void exportText(String filename, String content) { fileTransfer.exportText(filename, content); }
        @JavascriptInterface public void storagePermissions() { runOnUiThread(MainActivity.this::storagePermissions); }
        @JavascriptInterface public void stopCore() { runOnUiThread(() -> RuntimeService.stopCoreByUser(MainActivity.this)); }
    }
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if(requestCode==REQUEST_LOCK){
            String option=pendingScreenOption;pendingScreenOption=null;
            if(LockAdminReceiver.isActive(this)&&option!=null)setScreenOption(option,true);
            else{presentationChanged();if(option!=null)Toast.makeText(this,"未授予锁屏权限，相关开关保持关闭",Toast.LENGTH_SHORT).show();}
            return;
        }
        if (fileTransfer != null && fileTransfer.result(requestCode, resultCode, data)) return;
    }
    @Override public void onBackPressed() { if(darkView!=null){Toast.makeText(this,"长按屏幕提示可退出暗屏挂机，电源键可随时锁屏",Toast.LENGTH_SHORT).show();return;}evaluate("window.handleBack&&window.handleBack()"); }
    @Override protected void onSaveInstanceState(Bundle state) { state.putString("pendingScreenOption",pendingScreenOption);if (fileTransfer != null) fileTransfer.saveState(state); super.onSaveInstanceState(state); }
    @Override protected void onDestroy() { alive = false; if (fileTransfer != null) fileTransfer.close(); web.removeJavascriptInterface("Native"); web.destroy(); workers.shutdownNow(); super.onDestroy(); }
}
