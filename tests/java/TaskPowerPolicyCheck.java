package app.codex.termux;

/** Runs the service's real decision class with a deterministic monotonic clock. */
public final class TaskPowerPolicyCheck {
    private static int passed;
    private static final long TIMEOUT=30000;
    private static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);}
    private static void pass(String name){passed++;System.out.println("PASS "+name);}
    private static boolean update(TaskPowerPolicy p,int active,boolean done,boolean manual,boolean auto,boolean dark,long now){return p.update(active,done,manual,auto,dark,now,TIMEOUT);}
    public static void main(String[] args){
        TaskPowerPolicy p=new TaskPowerPolicy(0);
        check(!update(p,0,false,false,false,false,0),"idle must not lock");check(!p.keepScreenOn(true,true),"idle must not keep screen on");
        update(p,1,false,false,false,false,0);check(!p.keepScreenOn(false,false),"defaults must not keep screen on");check(!update(p,0,true,false,false,false,60000),"defaults must not lock");pass("disabled defaults and idle cleanup");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,false,0);check(p.keepScreenOn(true,false),"active foreground task stays on");
        check(update(p,0,true,false,true,false,TIMEOUT),"completion at the system timeout may lock");check(!p.keepScreenOn(true,false),"completion clears the screen flag");check(!update(p,0,false,false,true,false,60000),"replayed snapshot must not lock");pass("completion locks once at the timeout boundary and clears screen flags");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,false,0);
        check(!update(p,0,true,false,true,false,TIMEOUT-1000),"short task must not lock before timeout");
        check(p.remainingLockDelay(true,false,TIMEOUT-1000,TIMEOUT)==1000,"completion must retain a one-second pending lock");
        check(!update(p,0,false,false,true,false,TIMEOUT-1),"must wait through the remaining system timeout");
        check(update(p,0,false,false,true,false,TIMEOUT),"pending lock fires when the original timeout is reached");
        check(p.remainingLockDelay(true,false,TIMEOUT,TIMEOUT)==-1,"completed lock request is consumed once");pass("early completion waits for the remaining timeout and locks once");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,false,0);update(p,0,true,false,true,false,1000);
        update(p,1,false,false,true,false,2000);
        check(p.remainingLockDelay(true,false,40000,TIMEOUT)==-1,"starting new work cancels the previous completion's pending lock");
        check(!update(p,0,false,false,true,false,40000),"an unfinished new task cannot inherit the old lock request");pass("new work cancels a previously pending auto-lock");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,false,0);
        check(p.keepScreenOn(false,true,false),"auto-lock mode must hold the foreground screen awake during work");
        check(!update(p,1,false,false,true,false,TIMEOUT+1000),"an active task is never auto-locked even after the timeout");
        check(update(p,0,true,false,true,false,TIMEOUT+2000),"a task completed after the timeout may lock immediately");
        check(!p.keepScreenOn(false,true,false),"auto-lock screen hold is cleared after completion");pass("active work suppresses auto-lock until completion");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,false,0);
        check(!update(p,0,true,false,true,false,TIMEOUT-5000),"a failed task also waits for the normal timeout");
        p.userInteraction(TIMEOUT-4000);
        check(p.remainingLockDelay(true,false,TIMEOUT-4000,TIMEOUT)==TIMEOUT,"interaction during the wait restarts the full timeout");
        long restartedDeadline=2*TIMEOUT-4000;
        check(!update(p,0,false,false,true,false,restartedDeadline-1),"failure remains unlocked until the restarted deadline");
        check(update(p,0,false,false,true,false,restartedDeadline),"failure locks at the restarted normal timeout");pass("failure waits for the normal timeout and new interaction resets it");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,true,0);p.userInteraction(59000);
        check(!update(p,0,true,false,true,true,60000),"recent interaction overrides long task duration");
        check(p.remainingLockDelay(true,true,60000,TIMEOUT)==TIMEOUT-1000,"lock waits for the remaining timeout after recent activity");pass("recent user activity resets the inactivity clock");

        p=new TaskPowerPolicy(0);update(p,2,false,false,true,false,0);check(!update(p,1,true,false,true,false,40000),"another task is still running");
        check(p.running(),"remaining task is active");check(update(p,0,true,false,true,false,50000),"last natural task may lock");pass("concurrent tasks wait for the last completion");

        p=new TaskPowerPolicy(0);check(!update(p,0,false,false,true,true,60000),"old completion or setting changes must not lock");
        check(update(p,0,true,false,true,false,60000),"a task completed between polls may lock only after timeout");pass("short polling intervals and historical snapshots are distinguished");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,true,0);p.screenOff();
        check(p.running(),"manual power lock must not cancel work");check(!p.keepScreenOn(true,true)&&!p.keepScreenOn(false,true,false)&&!p.darken(true),"power lock suppresses screen presentation");
        update(p,1,false,false,true,true,50000);check(!p.keepScreenOn(true,true)&&!p.keepScreenOn(false,true,false),"polling must not undo a manual power lock");
        update(p,0,true,false,true,true,60000);update(p,1,false,false,true,true,61000);check(p.keepScreenOn(true,true),"a new task gets its own screen session");pass("manual screen-off stays effective for the current task");

        p=new TaskPowerPolicy(0);update(p,1,false,false,false,true,0);check(p.darken(true)&&p.keepScreenOn(false,true),"dark standby keeps its own screen on");
        check(update(p,0,true,false,false,true,40000),"dark standby may lock after timeout");pass("dark standby uses the same inactivity threshold");

        p=new TaskPowerPolicy(0);update(p,1,false,false,false,true,0);p.dismissDark();
        check(!p.darken(true)&&!p.keepScreenOn(false,true),"exiting standby restores normal display");check(!update(p,0,true,false,false,true,60000),"dismissed standby must not lock");pass("exiting standby cancels its implicit lock");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,true,0);p.dismissDark();
        check(p.keepScreenOn(true,true),"independent keep-on remains effective");check(update(p,0,true,false,true,true,60000),"independent auto-lock remains effective");pass("standby dismissal preserves independent choices");

        for(int mode=0;mode<3;mode++){
            p=new TaskPowerPolicy(0);update(p,1,false,false,mode!=1,mode!=0,0);
            check(!update(p,0,true,true,mode!=1,mode!=0,60000),"manual stop never locks in any mode");
            check(!p.running()&&!p.keepScreenOn(true,true),"manual stop releases screen state");
        }pass("manual chat terminal and core stops never request a lock");

        p=new TaskPowerPolicy(0);update(p,2,false,false,true,false,0);
        check(!update(p,1,true,true,true,false,40000),"manual stop of one concurrent task must not lock");
        check(update(p,0,true,false,true,false,80000),"a later independent natural completion retains the choice");pass("manual stop does not disable later natural completions");

        p=new TaskPowerPolicy(0);update(p,1,false,false,true,true,0);p.dismissDark();update(p,0,true,true,false,true,60000);update(p,1,false,false,false,true,61000);
        check(p.darken(true),"dismissal must not leak into the next task");check(!update(p,-1,false,false,true,true,62000)&&!p.running(),"invalid count cannot synthesize a completion");pass("new batches reset temporary display overrides");

        for(long timeout:new long[]{-1,0,Long.MAX_VALUE}){
            p=new TaskPowerPolicy(0);check(!p.update(0,true,false,true,true,60000,timeout),"missing disabled or unbounded timeout cannot trigger a lock");
        }
        p=new TaskPowerPolicy(100);p.userInteraction(50);check(!update(p,0,true,false,true,false,30100-1),"out-of-order interaction cannot move the clock backwards");
        check(!update(p,0,true,false,true,false,99),"clock regression must not lock");pass("invalid settings and clock regressions fail safely");
        System.out.println("Screen policy checks passed: "+passed);
    }
}
