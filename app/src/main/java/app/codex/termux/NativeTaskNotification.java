package app.codex.termux;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import org.json.JSONObject;

/** Sends native system notifications. It never creates an overlay window. */
final class NativeTaskNotification {
    static final int ID=9;
    static final String CHANNEL="codex-task-live";
    private static volatile Support cached;
    static final class Support {
        final int protocol; final Boolean allowed; final String platform;
        Support(int protocol,Boolean allowed){this.protocol=protocol;this.allowed=allowed;platform=NativeTaskSpec.platform(Build.VERSION.SDK_INT,protocol);}
        boolean ready(){return !"none".equals(platform)&&Boolean.TRUE.equals(allowed);}
        String signature(){return platform+":"+protocol+":"+allowed;}
    }
    static Support support(Context context){
        Support value=cached;if(value!=null)return value;
        int protocol=0;try{protocol=Settings.System.getInt(context.getContentResolver(),"notification_focus_protocol",0);}catch(RuntimeException ignored){}
        return new Support(protocol,null);
    }
    /** The provider query can block; call only from a worker, never from the UI thread. */
    static boolean refresh(Context context){
        Support previous=support(context);Boolean allowed=null;
        if(NativeTaskSpec.supportsFocus(previous.protocol)){
            try{
                Bundle query=new Bundle();query.putString("package",context.getPackageName());
                Bundle answer=context.getContentResolver().call(Uri.parse("content://miui.statusbar.notification.public"),"canShowFocus",null,query);
                if(answer!=null&&answer.containsKey("canShowFocus"))allowed=answer.getBoolean("canShowFocus",false);
            }catch(RuntimeException unavailable){/* Unknown permission is not reported as granted. */}
        }else if(Build.VERSION.SDK_INT>=36){
            try{allowed=(Boolean)NotificationManager.class.getMethod("canPostPromotedNotifications").invoke(context.getSystemService(Context.NOTIFICATION_SERVICE));}
            catch(ReflectiveOperationException|RuntimeException unavailable){}
        }
        Support next=new Support(previous.protocol,allowed);cached=next;return !previous.signature().equals(next.signature());
    }
    static void describe(Context context,JSONObject result) throws org.json.JSONException {
        Support value=support(context);
        NotificationChannel channel=((NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE)).getNotificationChannel(CHANNEL);
        result.put("nativeCapsuleSupported",!"none".equals(value.platform)).put("nativeCapsulePlatform",value.platform)
            .put("nativeFocusProtocol",value.protocol).put("nativeCapsulePermission","none".equals(value.platform)?"unsupported":value.allowed==null?"unknown":value.allowed?"granted":"denied")
            .put("nativeCapsuleChannelEnabled",channel==null||channel.getImportance()>NotificationManager.IMPORTANCE_MIN);
    }
    static boolean ready(Context context){
        if(!support(context).ready())return false;
        NotificationManager manager=(NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel=manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled()&&(channel==null||channel.getImportance()>NotificationManager.IMPORTANCE_MIN);
    }
    static void createChannel(Context context){
        NotificationChannel channel=new NotificationChannel(CHANNEL,"任务实时进度",NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("任务执行期间的系统进度通知与原生胶囊");channel.setSound(null,null);channel.enableVibration(false);
        ((NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE)).createNotificationChannel(channel);
    }
    static Notification build(Context context,String stage,long startedAt,String taskKey,boolean enabled){
        PendingIntent open=PendingIntent.getActivity(context,0,new Intent(context,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        PendingIntent dismiss=PendingIntent.getService(context,3,new Intent(context,RuntimeService.class).setAction("dismiss-live").setData(Uri.parse("codex-mobile://progress/"+Uri.encode(taskKey))).putExtra("taskKey",taskKey),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder=new Notification.Builder(context,CHANNEL).setSmallIcon(R.drawable.ic_task_status)
            .setContentTitle("Codex-mobile").setContentText(stage).setContentIntent(open).setDeleteIntent(dismiss)
            .setOnlyAlertOnce(true).setOngoing(true).setCategory(Notification.CATEGORY_PROGRESS)
            .setWhen(startedAt).setShowWhen(true).setUsesChronometer(true).setProgress(0,0,true)
            .setStyle(new Notification.BigTextStyle().bigText(stage));
        if(enabled){
            Support value=support(context);
            if(NativeTaskSpec.supportsFocus(value.protocol)){
                Bundle extras=new Bundle(),pics=new Bundle();pics.putParcelable(NativeTaskSpec.ICON,Icon.createWithResource(context,R.drawable.ic_task_status));
                extras.putBundle(NativeTaskSpec.PICS,pics);extras.putString(NativeTaskSpec.PARAM,new JSONObject(NativeTaskSpec.focus(stage)).toString());builder.addExtras(extras);
            }
            if(Build.VERSION.SDK_INT>=36){
                try{Notification.Builder.class.getMethod("setRequestPromotedOngoing",boolean.class).invoke(builder,true);}
                catch(ReflectiveOperationException|RuntimeException unavailable){try{Bundle extras=new Bundle();extras.putBoolean((String)Notification.class.getField("EXTRA_REQUEST_PROMOTED_ONGOING").get(null),true);builder.addExtras(extras);}catch(ReflectiveOperationException ignored){}}
                try{String brief=stage.length()>6?stage.substring(0,6):stage;Notification.Builder.class.getMethod("setShortCriticalText",String.class).invoke(builder,brief);}catch(ReflectiveOperationException|RuntimeException unavailable){}
            }
        }
        return builder.build();
    }
    static void openSettings(Context context){
        if(Build.VERSION.SDK_INT>=36&&!NativeTaskSpec.supportsFocus(support(context).protocol)){
            try{String action=(String)Settings.class.getField("ACTION_MANAGE_APP_PROMOTED_NOTIFICATIONS").get(null);context.startActivity(new Intent(action).setData(Uri.parse("package:"+context.getPackageName())).putExtra(Settings.EXTRA_APP_PACKAGE,context.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));return;}
            catch(ReflectiveOperationException|RuntimeException unavailable){}
        }
        context.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,context.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
}
