package app.codex.termux;

/** Task-bound decisions only; never wakes a display or dismisses the keyguard. */
final class TaskPowerPolicy {
    private int active;
    private long lastInteraction;
    private boolean screenSuppressed, darkDismissed, completionPending;

    TaskPowerPolicy(long now){lastInteraction=now;}
    void userInteraction(long now){lastInteraction=Math.max(lastInteraction,now);}
    boolean update(int count, boolean newCompletion, boolean manualStop, boolean autoLock, boolean darkStandby, long now, long screenTimeout) {
        int next=Math.max(0,count);
        if(active==0&&next>0){screenSuppressed=false;darkDismissed=false;completionPending=false;}
        if(newCompletion&&!manualStop&&(autoLock||darkStandby&&!darkDismissed))completionPending=true;
        if(manualStop&&next==0)completionPending=false;
        active=next;
        boolean idleLongEnough=screenTimeout>0&&now>=lastInteraction&&now-lastInteraction>=screenTimeout;
        boolean lock=active==0&&completionPending&&!manualStop&&idleLongEnough&&(autoLock||darkStandby&&!darkDismissed);
        if(lock)completionPending=false;
        return lock;
    }
    long remainingLockDelay(boolean autoLock, boolean darkStandby, long now, long screenTimeout) {
        if(active>0||!completionPending||screenTimeout<=0||!(autoLock||darkStandby&&!darkDismissed))return -1;
        if(now<lastInteraction)return screenTimeout;
        long elapsed=now-lastInteraction;
        return elapsed>=screenTimeout?0:screenTimeout-elapsed;
    }
    void cancelPendingLock(){completionPending=false;}
    int activeCount(){return active;}
    boolean running(){return active>0;}
    void screenOff(){screenSuppressed=true;}
    void dismissDark(){darkDismissed=true;}
    boolean keepScreenOn(boolean enabled,boolean darkStandby){return keepScreenOn(enabled,false,darkStandby);}
    boolean keepScreenOn(boolean enabled,boolean autoLock,boolean darkStandby){return running()&&!screenSuppressed&&(enabled||autoLock||darkStandby&&!darkDismissed);}
    boolean darken(boolean enabled){return running()&&enabled&&!screenSuppressed&&!darkDismissed;}
}
