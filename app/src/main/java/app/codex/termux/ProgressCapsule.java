package app.codex.termux;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.AlphaAnimation;
import android.view.animation.Animation;
import android.view.animation.PathInterpolator;
import android.widget.LinearLayout;
import android.widget.TextView;

/** A compact task surface; gestures and animation live entirely on the main thread. */
final class ProgressCapsule {
    private final Context context;
    private final WindowManager windows;
    private final SharedPreferences preferences;
    private LinearLayout capsule, details;
    private TextView label, elapsed, detailText;
    private View dot;
    private GradientDrawable background;
    private WindowManager.LayoutParams layout;
    private ValueAnimator motion;
    private String stage="正在执行任务";
    private float touchX, touchY;
    private int originX, originY;
    private boolean dragged, expanded, fixed;

    ProgressCapsule(Context context) {
        this.context=context;
        windows=(WindowManager)context.getSystemService(Context.WINDOW_SERVICE);
        preferences=context.getSharedPreferences("presentation",Context.MODE_PRIVATE);
    }
    private int dp(float value){return Math.round(value*context.getResources().getDisplayMetrics().density);}
    private int width(boolean open){return Math.min(dp(open?320:260),Math.max(dp(160),context.getResources().getDisplayMetrics().widthPixels-dp(24)));}
    private int height(boolean open){return dp(open?84:48);}

    void update(String stage,long startedAt,boolean running) {
        if(!preferences.getBoolean("overlay",false)||!Settings.canDrawOverlays(context)
            ||!((PowerManager)context.getSystemService(Context.POWER_SERVICE)).isInteractive()
            ||((KeyguardManager)context.getSystemService(Context.KEYGUARD_SERVICE)).isKeyguardLocked()){hide();return;}
        try {
            boolean requestedFixed=preferences.getBoolean("capsuleFixed",true);
            if(capsule!=null&&fixed!=requestedFixed)hide();
            fixed=requestedFixed;this.stage=stage;
            if(capsule==null)create();
            label.setText(expanded?"Codex-mobile":"Codex-mobile · "+stage);
            long seconds=Math.max(0,(System.currentTimeMillis()-startedAt)/1000);
            elapsed.setText(seconds>=3600?String.format(java.util.Locale.ROOT,"%d:%02d:%02d",seconds/3600,seconds/60%60,seconds%60):String.format(java.util.Locale.ROOT,"%d:%02d",seconds/60,seconds%60));
            GradientDrawable light=new GradientDrawable();light.setShape(GradientDrawable.OVAL);light.setColor(running?0xff5ce3b3:0xff94aeff);dot.setBackground(light);
            if(running&&dot.getAnimation()==null){AlphaAnimation pulse=new AlphaAnimation(0.4f,1f);pulse.setDuration(1000);pulse.setRepeatMode(Animation.REVERSE);pulse.setRepeatCount(Animation.INFINITE);dot.startAnimation(pulse);}
            if(!running)dot.clearAnimation();
            detailText.setText(stage);detailText.setContentDescription("当前步骤："+stage);
            if(motion==null){layout.width=width(expanded);layout.height=height(expanded);}
            clamp();windows.updateViewLayout(capsule,layout);
        }catch(RuntimeException unavailable){hide();}
    }

    private void create(){
        expanded=false;capsule=new LinearLayout(context);capsule.setOrientation(LinearLayout.VERTICAL);
        capsule.setPadding(dp(13),dp(7),dp(5),dp(7));capsule.setClipChildren(true);capsule.setClipToPadding(true);
        background=new GradientDrawable();background.setColor(0xff111b2b);
        background.setCornerRadius(dp(26));background.setStroke(dp(1),0xff384f64);capsule.setBackground(background);capsule.setElevation(dp(6));
        LinearLayout header=new LinearLayout(context);header.setGravity(Gravity.CENTER_VERTICAL);capsule.addView(header,new LinearLayout.LayoutParams(-1,dp(34)));
        dot=new View(context);LinearLayout.LayoutParams dotParams=new LinearLayout.LayoutParams(dp(6),dp(6));dotParams.rightMargin=dp(9);header.addView(dot,dotParams);
        label=new TextView(context);label.setTextColor(0xffe5edf7);label.setTextSize(11);label.setTypeface(Typeface.DEFAULT,Typeface.BOLD);label.setSingleLine(true);label.setEllipsize(TextUtils.TruncateAt.END);header.addView(label,new LinearLayout.LayoutParams(0,-2,1));
        elapsed=new TextView(context);elapsed.setTextColor(0xff9fb6c2);elapsed.setTextSize(10);elapsed.setTypeface(Typeface.MONOSPACE);elapsed.setPadding(dp(9),0,dp(2),0);header.addView(elapsed);
        TextView close=new TextView(context);close.setText("×");close.setTextColor(0xff8aa3b2);close.setTextSize(18);close.setGravity(Gravity.CENTER);close.setContentDescription("关闭进度悬浮窗，可在设置重新开启");header.addView(close,new LinearLayout.LayoutParams(dp(34),dp(34)));
        close.setOnClickListener(view->{RuntimeService.userInteraction();preferences.edit().putBoolean("overlay",false).apply();hide();RuntimeService.refreshPresentation();});
        details=new LinearLayout(context);details.setGravity(Gravity.CENTER_VERTICAL);details.setPadding(dp(15),dp(3),dp(12),0);details.setVisibility(View.GONE);details.setAlpha(0f);capsule.addView(details,new LinearLayout.LayoutParams(-1,dp(36)));
        detailText=new TextView(context);detailText.setTextColor(0xffb4dcca);detailText.setTextSize(13);detailText.setSingleLine(true);detailText.setEllipsize(TextUtils.TruncateAt.END);details.addView(detailText,new LinearLayout.LayoutParams(-1,-2));
        layout=new WindowManager.LayoutParams(width(false),height(false),WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE|WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,PixelFormat.TRANSLUCENT);
        layout.gravity=Gravity.TOP|(fixed?Gravity.CENTER_HORIZONTAL:Gravity.LEFT);
        layout.x=fixed?0:preferences.getInt("capsuleX",dp(18));layout.y=fixed?dp(8):preferences.getInt("capsuleY",dp(70));
        final LinearLayout surface=capsule;
        capsule.setContentDescription("Codex-mobile 任务进度，单击展开或收起，双击返回应用"+(fixed?"，固定在顶部":"，可拖动移动"));
        capsule.setOnClickListener(view->{RuntimeService.userInteraction();setExpanded(!expanded);});
        GestureDetector gestures=new GestureDetector(context,new GestureDetector.SimpleOnGestureListener(){
            @Override public boolean onDown(MotionEvent event){return true;}
            @Override public boolean onSingleTapConfirmed(MotionEvent event){if(capsule==surface)surface.performClick();return true;}
            @Override public boolean onDoubleTap(MotionEvent event){if(capsule==surface){RuntimeService.userInteraction();openApp();}return true;}
            @Override public boolean onScroll(MotionEvent down,MotionEvent event,float dx,float dy){
                if(capsule!=surface)return true;
                dragged=true;
                if(!fixed){layout.x=originX+Math.round(event.getRawX()-touchX);layout.y=originY+Math.round(event.getRawY()-touchY);clamp();try{windows.updateViewLayout(capsule,layout);}catch(RuntimeException unavailable){hide();}}
                return true;
            }
        });
        gestures.setIsLongpressEnabled(false);
        capsule.setOnTouchListener((view,event)->{
            RuntimeService.userInteraction();
            if(event.getActionMasked()==MotionEvent.ACTION_DOWN){touchX=event.getRawX();touchY=event.getRawY();originX=layout.x;originY=layout.y;dragged=false;}
            gestures.onTouchEvent(event);
            if(event.getActionMasked()==MotionEvent.ACTION_UP&&dragged&&!fixed&&capsule==surface)preferences.edit().putInt("capsuleX",layout.x).putInt("capsuleY",layout.y).apply();
            return true;
        });
        clamp();windows.addView(capsule,layout);
    }

    private void openApp(){try{context.startActivity(new Intent(context,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP));}catch(RuntimeException ignored){}}
    private void setExpanded(boolean value){
        if(capsule==null)return;
        if(motion!=null){ValueAnimator previous=motion;motion=null;previous.cancel();}
        expanded=value;label.setText(value?"Codex-mobile":"Codex-mobile · "+stage);details.setVisibility(View.VISIBLE);
        final int fromWidth=layout.width,fromHeight=layout.height,toWidth=width(value),toHeight=height(value);
        ValueAnimator animation=ValueAnimator.ofFloat(0f,1f);motion=animation;
        animation.setDuration(260);animation.setInterpolator(new PathInterpolator(0.2f,0f,0f,1f));
        animation.addUpdateListener(frame->{
            if(capsule==null||motion!=frame)return;
            float progress=(float)frame.getAnimatedValue();layout.width=Math.round(fromWidth+(toWidth-fromWidth)*progress);layout.height=Math.round(fromHeight+(toHeight-fromHeight)*progress);
            float reveal=Math.max(0f,Math.min(1f,(float)(layout.height-height(false))/(height(true)-height(false))));
            details.setAlpha(reveal);details.setTranslationY(dp(5)*(1f-reveal));background.setCornerRadius(dp(24-reveal*3));
            clamp();try{windows.updateViewLayout(capsule,layout);}catch(RuntimeException unavailable){hide();}
        });
        animation.addListener(new AnimatorListenerAdapter(){@Override public void onAnimationEnd(Animator finished){if(motion!=finished||capsule==null)return;motion=null;details.setVisibility(expanded?View.VISIBLE:View.GONE);}});
        animation.start();
    }
    private void clamp(){
        if(layout==null)return;
        int screenWidth=context.getResources().getDisplayMetrics().widthPixels,screenHeight=context.getResources().getDisplayMetrics().heightPixels;
        if(fixed){layout.x=0;layout.y=dp(8);return;}
        layout.x=Math.max(0,Math.min(layout.x,Math.max(0,screenWidth-layout.width)));
        layout.y=Math.max(dp(24),Math.min(layout.y,Math.max(dp(24),screenHeight-layout.height-dp(24))));
    }
    void hide(){
        if(motion!=null){ValueAnimator previous=motion;motion=null;previous.cancel();}
        if(capsule!=null){LinearLayout previous=capsule;capsule=null;try{dot.clearAnimation();windows.removeViewImmediate(previous);}catch(RuntimeException ignored){}}
    }
}
