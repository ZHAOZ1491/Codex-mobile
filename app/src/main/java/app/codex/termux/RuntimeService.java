package app.codex.termux;

import android.app.*;
import android.content.Intent;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;
import android.os.IBinder;
import android.os.Build;
import android.os.SystemClock;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Owns the bridge independently from the Activity and its WebView. */
public final class RuntimeService extends Service {
    private static final String CHANNEL = "codex-runtime";
    private static final String COMPLETE_CHANNEL="codex-task-complete", SILENT_CHANNEL="codex-task-silent";
    private static volatile RuntimeService instance;
    private static volatile long lastInteraction=SystemClock.elapsedRealtime();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService observer=Executors.newSingleThreadScheduledExecutor();
    private final Handler main=new Handler(Looper.getMainLooper());
    private final long observingSince=System.currentTimeMillis();
    private volatile Process process;
    private volatile boolean destroyed;
    private volatile boolean stoppingByUser;
    private volatile JSONObject activity;
    private volatile int bridgePort;
    private volatile String bridgeToken;
    private ProgressCapsule capsule;
    private TaskScreenController screen;
    private String lastNotice="";
    private String lastTaskNotice="",dismissedTask="";
    private boolean lastTaskNativeEnabled;
    private long supportCheckedAt;
    private JSONObject latestCompletion;
    @Override public void onCreate() {
        super.onCreate();
        instance=this;capsule=new ProgressCapsule(this);screen=new TaskScreenController(this);
        screen.userInteraction(lastInteraction);
        MainActivity visible=MainActivity.foregroundActivity();if(visible!=null)screen.attach(visible);
        NotificationManager manager=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        manager.cancel(NativeTaskNotification.ID);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Codex-mobile 运行状态", NotificationManager.IMPORTANCE_LOW));
        NativeTaskNotification.createChannel(this);
        NotificationChannel complete=new NotificationChannel(COMPLETE_CHANNEL,"任务完成提示音",NotificationManager.IMPORTANCE_DEFAULT);
        complete.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        manager.createNotificationChannel(complete);
        NotificationChannel silent=new NotificationChannel(SILENT_CHANNEL,"任务完成（静音）",NotificationManager.IMPORTANCE_LOW);silent.setSound(null,null);manager.createNotificationChannel(silent);
        startForeground(7, notification("正在准备内置运行环境…"));
        observer.scheduleWithFixedDelay(this::observe,1,1,TimeUnit.SECONDS);
    }
    private Notification notification(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RuntimeService.class).setAction("stop"), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder=new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_launcher).setContentTitle("Codex-mobile")
            .setContentText(text).setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true).addAction(new Notification.Action.Builder(null,"停止核心",stop).build());
        return builder.build();
    }
    private void status(String text) { getSharedPreferences("runtime", MODE_PRIVATE).edit().putString("status", text).apply(); ((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).notify(7,notification(text)); }
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (intent != null && "stop".equals(intent.getAction())) { markUserStop();stopSelf(); return START_NOT_STICKY; }
        if(intent!=null&&"dismiss-live".equals(intent.getAction())){String task=intent.getStringExtra("taskKey");if(task!=null){dismissedTask=task;if(lastTaskNotice.startsWith(task+"|"))clearTaskNotification();}return START_NOT_STICKY;}
        worker.execute(() -> {
            if (destroyed || process != null && process.isAlive()) return;
            try {
                status("正在准备内置运行环境，首次启动需要解压…");
                EmbeddedRuntime runtime = EmbeddedRuntime.prepare(this);
                if (destroyed) return;
                SharedPreferences prefs = getSharedPreferences("connection", MODE_PRIVATE);
                String token = prefs.getString("token", null); int port = prefs.getInt("port", 0);
                if (token == null || port == 0) throw new IOException("请打开 App 初始化连接");
                bridgeToken=token;bridgePort=port;
                File log = new File(getFilesDir(), "runtime.log");
                Process child = runtime.bridge(token,port).start(); process = child;
                if (destroyed) { child.destroy(); return; }
                status("本机核心正在运行 · 点击返回 App");
                Thread monitor = new Thread(() -> {
                    try (InputStream in = child.getInputStream(); OutputStream out = new FileOutputStream(log)) {
                        byte[] buffer = new byte[8192]; int n; long total=0;
                        while ((n=in.read(buffer))!=-1) { if(total<2*1024*1024) out.write(buffer,0,n); total+=n; }
                        int code=child.waitFor();
                        if (!destroyed) main.post(()->{if(!destroyed){screen.userInteraction(lastInteraction);screen.finishStoppedTasks(stoppingByUser);status("核心已退出（"+code+"），可在 App 重新启动");stopSelf();}});
                    } catch (Exception e) { if(!destroyed) status("核心监控错误："+e.getMessage()); }
                },"codex-runtime-log"); monitor.start();
            } catch (Exception e) { status("启动失败：" + e.getMessage()); stopSelf(); }
        });
        return START_NOT_STICKY;
    }
    private void observe(){
        if(!destroyed&&SystemClock.elapsedRealtime()-supportCheckedAt>=30000){supportCheckedAt=SystemClock.elapsedRealtime();if(NativeTaskNotification.refresh(this))main.post(()->{if(!destroyed){renderProgress();MainActivity visible=MainActivity.foregroundActivity();if(visible!=null)visible.refreshPresentationSettings();}});}
        Process child=process;if(destroyed||child==null||!child.isAlive()||bridgePort==0)return;
        HttpURLConnection connection=null;
        try{
            connection=(HttpURLConnection)new URL("http://127.0.0.1:"+bridgePort+"/activity").openConnection();
            connection.setConnectTimeout(1500);connection.setReadTimeout(2500);connection.setInstanceFollowRedirects(false);connection.setRequestProperty("Authorization","Bearer "+bridgeToken);
            if(connection.getResponseCode()!=200)return;
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();try(InputStream in=connection.getInputStream()){byte[] buffer=new byte[4096];int n;while((n=in.read(buffer))!=-1){if(bytes.size()+n>65536)throw new IOException("Activity response too large");bytes.write(buffer,0,n);}}
            JSONObject value=new JSONObject(new String(bytes.toByteArray(),StandardCharsets.UTF_8));
            SharedPreferences state=getSharedPreferences("presentation",MODE_PRIVATE);String server=value.getString("instance");
            long cursor=server.equals(state.getString("progressInstance",""))?state.getLong("completionSequence",0):0;
            JSONArray completions=value.optJSONArray("completions");
            java.util.ArrayList<JSONObject> fresh=new java.util.ArrayList<>();
            if(completions!=null)for(int i=0;i<completions.length();i++){
                JSONObject done=completions.getJSONObject(i);long seq=done.optLong("sequence");if(seq<=cursor)continue;cursor=seq;
                state.edit().putString("progressInstance",server).putLong("completionSequence",cursor).apply();
                if(done.optLong("finishedAt")>=observingSince)fresh.add(done);
            }
            state.edit().putString("progressInstance",server).putLong("completionSequence",Math.max(cursor,value.optLong("sequence"))).apply();
            main.post(()->{
                if(destroyed||stoppingByUser)return;
                for(JSONObject done:fresh){latestCompletion=done;if(!done.optBoolean("manualStop",false)&&!"interrupted".equals(done.optString("status")))try{notifyCompletion(done);}catch(RuntimeException denied){/* A denied notification must not block screen-state cleanup or locking. */}}
                boolean manualStop=false;for(JSONObject done:fresh)if(done.optBoolean("manualStop",false))manualStop=true;
                activity=value;renderProgress();screen.userInteraction(lastInteraction);screen.accept(value,!fresh.isEmpty(),manualStop);
            });
        }catch(Exception temporarilyUnavailable){/* Retry independently of the Activity/WebView. */}
        finally{if(connection!=null)connection.disconnect();}
    }
    private void notifyCompletion(JSONObject done){
        boolean failed=!"completed".equals(done.optString("status"));
        boolean sound=getSharedPreferences("presentation",MODE_PRIVATE).getBoolean("completionSound",true);
        PendingIntent open=PendingIntent.getActivity(this,2,new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        long seconds=Math.max(0,(done.optLong("finishedAt")-done.optLong("startedAt"))/1000);
        Notification notice=new Notification.Builder(this,sound?COMPLETE_CHANNEL:SILENT_CHANNEL).setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(failed?"Codex-mobile · 任务未完成":"Codex-mobile · 任务已完成")
            .setContentText((failed?"请返回查看执行记录":"结果已就绪，点击查看")+" · 用时 "+seconds+" 秒")
            .setContentIntent(open).setAutoCancel(true).setTimeoutAfter(600000).setCategory(Notification.CATEGORY_STATUS).build();
        ((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).notify(8,notice);
    }
    private void renderProgress(){
        if(destroyed)return;JSONObject value=activity;if(value==null){capsule.hide();clearTaskNotification();return;}
        boolean nativeEnabled=getSharedPreferences("presentation",MODE_PRIVATE).getBoolean("nativeCapsule",true);
        NativeTaskNotification.Support support=NativeTaskNotification.support(this);
        boolean nativeReady=nativeEnabled&&NativeTaskNotification.ready(this);
        JSONObject current=value.optJSONObject("current");String notice;
        if(current!=null){
            String label=current.optString("label","正在执行");int count=value.optInt("active",1);if(count>1)label+=" · "+count+" 项";
            long startedAt=current.optLong("startedAt",System.currentTimeMillis());
            String taskKey=value.optString("instance")+":"+current.optString("id")+":"+startedAt;
            if(nativeReady)capsule.hide();else capsule.update(label,startedAt,true);
            String taskNotice=taskKey+"|"+label+"|"+nativeEnabled+"|"+support.signature();
            if(!lastTaskNotice.isEmpty()&&lastTaskNativeEnabled!=nativeEnabled)clearTaskNotification();
            if(taskKey.equals(dismissedTask))clearTaskNotification();
            else if(!taskNotice.equals(lastTaskNotice))try{((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).notify(NativeTaskNotification.ID,NativeTaskNotification.build(this,label,startedAt,taskKey,nativeEnabled));lastTaskNotice=taskNotice;lastTaskNativeEnabled=nativeEnabled;}catch(RuntimeException denied){/* Keep the task and screen policy running if notification permission is denied. */}
            notice="本机核心正在运行 · 点击返回 App";
        }else{
            clearTaskNotification();notice="本机核心正在运行 · 点击返回 App";JSONObject done=latestCompletion;
            if(!nativeReady&&done!=null&&System.currentTimeMillis()-done.optLong("finishedAt")<5000){long duration=done.optLong("finishedAt")-done.optLong("startedAt");String result="completed".equals(done.optString("status"))?"任务已完成":"interrupted".equals(done.optString("status"))?"任务已中断":"任务未完成";capsule.update(result,System.currentTimeMillis()-duration,false);}else capsule.hide();
        }
        String key=notice;
        if(!key.equals(lastNotice)){lastNotice=key;try{((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).notify(7,notification(notice));}catch(RuntimeException denied){/* The task and its screen policy continue without notification permission. */}}
    }
    private void clearTaskNotification(){if(!lastTaskNotice.isEmpty()){((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).cancel(NativeTaskNotification.ID);lastTaskNotice="";}}
    static void refreshPresentation(){RuntimeService service=instance;if(service!=null)service.main.post(()->{if(!service.destroyed){service.renderProgress();service.screen.render();}});}
    static void attachActivity(MainActivity activity){RuntimeService service=instance;if(service!=null)service.screen.attach(activity);}
    static void detachActivity(MainActivity activity){RuntimeService service=instance;if(service!=null)service.screen.detach(activity);}
    static void dismissDarkStandby(){RuntimeService service=instance;if(service!=null)service.screen.dismissDark();}
    static void userInteraction(){
        long when=SystemClock.elapsedRealtime();lastInteraction=when;
        RuntimeService service=instance;if(service!=null){if(Looper.myLooper()==Looper.getMainLooper()){if(!service.destroyed)service.screen.userInteraction(when);}else service.main.post(()->{if(!service.destroyed)service.screen.userInteraction(when);});}
    }
    private void markUserStop(){stoppingByUser=true;userInteraction();screen.finishStoppedTasks(true);}
    static void stopCoreByUser(Context context){RuntimeService service=instance;if(service!=null)service.markUserStop();context.stopService(new Intent(context,RuntimeService.class));}
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() { destroyed=true;if(instance==this)instance=null;observer.shutdownNow();main.removeCallbacksAndMessages(null);clearTaskNotification();if(screen!=null)screen.close();if(capsule!=null)capsule.hide();Process child=process; if(child!=null) child.destroy(); worker.shutdownNow(); stopForeground(true); super.onDestroy(); }
}
