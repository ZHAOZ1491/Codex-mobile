package app.codex.termux;

/** Task-bound decisions only; never wakes a display or dismisses the keyguard. */
final class TaskPowerPolicy {
    private int active;
    private long lastInteraction;
    private boolean screenSuppressed, darkDismissed;

    TaskPowerPolicy(long now){lastInteraction=now;}
    void userInteraction(long now){lastInteraction=Math.max(lastInteraction,now);}
    boolean update(int count, boolean newCompletion, boolean manualStop, boolean autoLock, boolean darkStandby, long now, long screenTimeout) {
        int next=Math.max(0,count);
        if(active==0&&next>0){screenSuppressed=false;darkDismissed=false;}
        active=next;
        boolean idleLongEnough=screenTimeout>0&&now>=lastInteraction&&now-lastInteraction>=screenTimeout;
        return active==0&&newCompletion&&!manualStop&&idleLongEnough&&(autoLock||darkStandby&&!darkDismissed);
    }
    boolean running(){return active>0;}
    void screenOff(){screenSuppressed=true;}
    void dismissDark(){darkDismissed=true;}
    boolean keepScreenOn(boolean enabled,boolean darkStandby){return running()&&!screenSuppressed&&(enabled||darkStandby&&!darkDismissed);}
    boolean darken(boolean enabled){return running()&&enabled&&!screenSuppressed&&!darkDismissed;}
}
