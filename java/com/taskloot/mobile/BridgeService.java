package com.taskloot.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

/**
 * 前台服务：让本地 HTTP 桥接（127.0.0.1:8765）在 App 退到后台后继续运行，
 * 这样 Via 里的网页锁脚本还能继续轮询拿额度。
 */
public class BridgeService extends Service {

    public static final String CHANNEL_ID = "taskloot_bridge";
    public static final int NOTIFICATION_ID = 1001;

    private static volatile boolean uiForeground = false;

    private HandlerThread timerThread;
    private Handler timerHandler;
    private long lastTickMs = 0L;
    private boolean prevCanCount = false;
    private String lastTimerNotifText = null;

    /** MainActivity 可见时由 WebView JS 计时；不可见时由前台服务接管亮屏计时。 */
    public static void setUiForeground(boolean visible) {
        uiForeground = visible;
    }

    private final Runnable timerRunnable = new Runnable() {
        @Override
        public void run() {
            long now = SystemClock.elapsedRealtime();
            double dt = lastTickMs == 0L ? 0.0 : (now - lastTickMs) / 1000.0;
            lastTickMs = now;

            boolean screenOn = isScreenOn();
            boolean canCount = screenOn && !uiForeground;
            if (canCount && prevCanCount && dt > 0.0) {
                double capped = Math.min(2.0, dt);
                StateStore.TickResult res =
                        StateStore.get(BridgeService.this).tickActiveTime(capped);
                updateTimerNotification(res);
            }
            prevCanCount = canCount;

            if (timerHandler != null) {
                timerHandler.postDelayed(this, 1000L);
            }
        }
    };

    private boolean isScreenOn() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isInteractive();
    }

    private void updateTimerNotification(StateStore.TickResult res) {
        String text;
        if (res.hasActive) {
            text = "亮屏计时中：" + res.title + (res.reachedTarget ? "（已达标）" : "");
        } else {
            text = getString(R.string.notif_text);
        }
        if (text.equals(lastTimerNotifText)) return;
        lastTimerNotifText = text;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
        try {
            LocalServer.start(this);
        } catch (Exception ignored) {
        }
        lastTickMs = SystemClock.elapsedRealtime();
        timerThread = new HandlerThread("taskloot-timer");
        timerThread.start();
        timerHandler = new Handler(timerThread.getLooper());
        timerHandler.postDelayed(timerRunnable, 1000L);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (timerHandler != null) timerHandler.removeCallbacksAndMessages(null);
        if (timerThread != null) timerThread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.notif_channel),
                    NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription(getString(R.string.notif_text));
            ch.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification() {
        return buildNotification(getString(R.string.notif_text));
    }

    private Notification buildNotification(String text) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, intent, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setSmallIcon(R.drawable.ic_notif)
                .setContentTitle(getString(R.string.notif_title))
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pi);
        return b.build();
    }
}
