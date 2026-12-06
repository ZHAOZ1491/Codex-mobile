package app.codex.termux;

import android.app.admin.DeviceAdminReceiver;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

/** Requests only the system force-lock policy, never password or wipe policies. */
public final class LockAdminReceiver extends DeviceAdminReceiver {
    static ComponentName component(Context context){return new ComponentName(context,LockAdminReceiver.class);}
    static boolean isActive(Context context){
        DevicePolicyManager manager=(DevicePolicyManager)context.getSystemService(Context.DEVICE_POLICY_SERVICE);
        return manager!=null&&manager.isAdminActive(component(context));
    }
    @Override public void onDisabled(Context context,Intent intent){
        context.getSharedPreferences("presentation",Context.MODE_PRIVATE).edit().putBoolean("autoLock",false).putBoolean("darkStandby",false).apply();
        RuntimeService.refreshPresentation();
    }
}
