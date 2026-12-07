package app.codex.termux;

import android.app.KeyguardManager;
import android.app.admin.DevicePolicyManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import java.lang.ref.WeakReference;
import org.json.JSONObject;

/** Main-thread owner of task CPU lifetime, foreground screen flags and opt-in locking. */
final class TaskScreenController {
    private final Context context;
    private final SharedPreferences preferences;
    private final PowerManager power;
    private final KeyguardManager keyguard;
    private final PowerManager.WakeLock cpu;
    private final TaskPowerPolicy policy=new TaskPowerPolicy(SystemClock.elapsedRealtime());
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Runnable pendingAutoLock=()->checkPendingAutoLock();
    private WeakReference<MainActivity> activity=new WeakReference<>(null);
    private String label="正在执行任务";
    private long renewedAt;
    private boolean registered,closed;
    private final BroadcastReceiver screenOff=new BroadcastReceiver(){
        @Override public void onReceive(Context context,Intent intent){policy.screenOff();render();}
    };
    TaskScreenController(Context context){
        this.context=context;
        preferences=context.getSharedPreferences("presentation",Context.MODE_PRIVATE);
        power=(PowerManager)context.getSystemService(Context.POWER_SERVICE);
        keyguard=(KeyguardManager)context.getSystemService(Context.KEYGUARD_SERVICE);
        cpu=power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"Codex-mobile:task");cpu.setReferenceCounted(false);
        IntentFilter filter=new IntentFilter(Intent.ACTION_SCREEN_OFF);
        if(Build.VERSION.SDK_INT>=33)context.registerReceiver(screenOff,filter,Context.RECEIVER_NOT_EXPORTED);else context.registerReceiver(screenOff,filter);
        registered=true;
    }
    void attach(MainActivity value){if(!closed){activity=new WeakReference<>(value);render();}}
    void detach(MainActivity value){if(activity.get()==value){value.applyTaskScreen(false,false,label);activity.clear();}}
    boolean running(){return policy.running();}
    void userInteraction(long when){if(!closed){policy.userInteraction(when);scheduleAutoLock();}}
    private long screenTimeout(){
        try{return Settings.System.getLong(context.getContentResolver(),Settings.System.SCREEN_OFF_TIMEOUT);}
        catch(Settings.SettingNotFoundException|SecurityException unavailable){return -1;}
    }
    void accept(JSONObject snapshot,boolean newCompletion,boolean manualStop){
        if(closed)return;
        JSONObject current=snapshot.optJSONObject("current");
        if(current!=null){label=current.optString("label","正在执行任务");int count=snapshot.optInt("active");if(count>1)label+=" · "+count+" 项";}
        boolean lock=policy.update(snapshot.optInt("active"),newCompletion,manualStop,preferences.getBoolean("autoLock",false),preferences.getBoolean("darkStandby",false),SystemClock.elapsedRealtime(),screenTimeout());
        render();if(lock)lockNow();
    }
    void dismissDark(){policy.dismissDark();if(!preferences.getBoolean("autoLock",false))policy.cancelPendingLock();render();}
    void finishStoppedTasks(boolean manualStop){
        boolean lock=policy.update(0,policy.running(),manualStop,preferences.getBoolean("autoLock",false),preferences.getBoolean("darkStandby",false),SystemClock.elapsedRealtime(),screenTimeout());
        render();if(lock)lockNow();
    }
    void render(){
        if(closed)return;
        boolean dark=preferences.getBoolean("darkStandby",false),keep=preferences.getBoolean("keepScreenOn",false);
        boolean managed=keep||dark||preferences.getBoolean("autoLock",false);
        try{
            long now=SystemClock.elapsedRealtime();
            if(policy.running()&&managed){if(!cpu.isHeld()||now-renewedAt>300000){cpu.acquire(600000);renewedAt=now;}}
            else if(cpu.isHeld())cpu.release();
        }catch(RuntimeException ignored){/* Screen flags and locking can still work without a CPU lock. */}
        MainActivity visible=activity.get();
        if(visible!=null){boolean interactive=power.isInteractive()&&!keyguard.isKeyguardLocked();visible.applyTaskScreen(interactive&&policy.keepScreenOn(keep,preferences.getBoolean("autoLock",false),dark),interactive&&policy.darken(dark),label);}
        scheduleAutoLock();
    }
    private void scheduleAutoLock(){
        if(closed)return;
        main.removeCallbacks(pendingAutoLock);
        boolean auto=preferences.getBoolean("autoLock",false),dark=preferences.getBoolean("darkStandby",false);
        if(!auto&&!dark){policy.cancelPendingLock();return;}
        long delay=policy.remainingLockDelay(auto,dark,SystemClock.elapsedRealtime(),screenTimeout());
        if(delay>=0)main.postDelayed(pendingAutoLock,delay);
    }
    private void checkPendingAutoLock(){
        if(closed)return;
        boolean lock=policy.update(policy.activeCount(),false,false,preferences.getBoolean("autoLock",false),preferences.getBoolean("darkStandby",false),SystemClock.elapsedRealtime(),screenTimeout());
        render();
        if(lock)lockNow();
    }
    private void lockNow(){
        // A manually locked/off screen stays untouched; no wake-up flags are used anywhere.
        if(!power.isInteractive()||keyguard.isKeyguardLocked())return;
        try{
            if(!LockAdminReceiver.isActive(context))throw new SecurityException("请先授予锁屏权限");
            ((DevicePolicyManager)context.getSystemService(Context.DEVICE_POLICY_SERVICE)).lockNow();
        }catch(RuntimeException unavailable){preferences.edit().putString("screenMessage","自动锁屏未执行，请检查系统锁屏权限。").apply();}
    }
    void close(){
        if(closed)return;
        main.removeCallbacks(pendingAutoLock);
        MainActivity visible=activity.get();if(visible!=null)visible.applyTaskScreen(false,false,label);activity.clear();
        if(cpu.isHeld())cpu.release();if(registered)context.unregisterReceiver(screenOff);registered=false;closed=true;
    }
}
